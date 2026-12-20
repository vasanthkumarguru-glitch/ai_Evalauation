/**
 * Static checks of the sample apps' Docker setup (sample-apps/): every image is pinned, both halves of
 * the CS agents demo come from the same commit, and nothing is reachable beyond the loopback interface.
 * `docker compose config` and a live `npm run apps:up` check the rest.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import { parse } from 'yaml';

import { fromRepoRoot } from '../support/env';

const COMPOSE_FILE = 'sample-apps/docker-compose.yml';
const DOCKERFILES = ['sample-apps/cs-agents/Dockerfile.backend', 'sample-apps/cs-agents/Dockerfile.ui'];
const REQUIREMENTS_IN = 'sample-apps/cs-agents/requirements.in';
const REQUIREMENTS_LOCK = 'sample-apps/cs-agents/requirements.lock';
const PINNED_BY_DIGEST = /^[^\s@]+@sha256:[0-9a-f]{64}$/;
const LOOPBACK = '127.0.0.1';

interface ComposeService {
  image?: string;
  build?: { context: string; dockerfile?: string };
  ports?: (string | { host_ip?: string })[];
  network_mode?: string;
  privileged?: boolean;
  cap_add?: string[];
}

function read(file: string): string {
  return readFileSync(fromRepoRoot(file), 'utf8');
}

interface Dockerfile {
  file: string;
  /** Default values of the ARG instructions. */
  args: Map<string, string>;
  /** The image every stage starts FROM, with ${ARG} references filled in. */
  baseImages: string[];
}

function parseDockerfile(file: string): Dockerfile {
  const args = new Map<string, string>();
  const stages = new Set<string>();
  const baseImages: string[] = [];
  const instructions = read(file)
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  for (const instruction of instructions) {
    const arg = /^ARG\s+(?<name>\w+)=(?<value>\S+)$/i.exec(instruction)?.groups;
    if (arg?.name && arg.value) args.set(arg.name, arg.value);
    const from = /^FROM\s+(?:--platform=\S+\s+)?(?<image>\S+)(?:\s+AS\s+(?<stage>\S+))?$/i.exec(
      instruction,
    )?.groups;
    if (from?.image) {
      const image = from.image.replace(/\$\{(\w+)\}/g, (_, name: string) => args.get(name) ?? `\${${name}}`);
      if (!stages.has(image)) baseImages.push(image);
      if (from.stage) stages.add(from.stage);
    }
  }
  return { file, args, baseImages };
}

const services = Object.entries(
  (parse(read(COMPOSE_FILE)) as { services: Record<string, ComposeService> }).services,
);
const dockerfiles = DOCKERFILES.map(parseDockerfile);

/** Services that pull a published image, with that image reference. */
function pulledImages(): [string, string][] {
  return services.flatMap(([name, service]) => (service.build ? [] : [[name, service.image ?? '(none)']]));
}

/** Services built from a Dockerfile in this repository: their Dockerfile and the image tag they get. */
function builtImages(): { name: string; dockerfile: string; image: string }[] {
  return services.flatMap(([name, { build, image }]) =>
    build
      ? [
          {
            name,
            dockerfile: path.posix.join('sample-apps', build.context, build.dockerfile ?? 'Dockerfile'),
            image: image ?? '(none)',
          },
        ]
      : [],
  );
}

/** The host address every published port binds to (an empty string means all interfaces). */
function publishedAddresses(): string[] {
  return services.flatMap(([, service]) =>
    (service.ports ?? []).map((port) =>
      typeof port === 'string'
        ? (/^(\d{1,3}(?:\.\d{1,3}){3}|\[[^\]]*\]):/.exec(port)?.[1] ?? '')
        : (port.host_ip ?? ''),
    ),
  );
}

/** The `--exclude-newer` timestamp a requirements file documents or was generated with. */
function excludeNewer(file: string): string | undefined {
  return /--exclude-newer\s+(\S+)/.exec(read(file))?.[1];
}

/** Each requirement of the lock with the number of hashes pinned for it. */
function lockedRequirements(): { requirement: string; hashes: number }[] {
  return read(REQUIREMENTS_LOCK)
    .split(/\r?\n(?=\S)/)
    .filter((entry) => !entry.startsWith('#'))
    .map((entry) => ({
      requirement: entry.trim().split(/\s/, 1)[0] ?? '',
      hashes: entry.match(/--hash=sha256:[0-9a-f]{64}/g)?.length ?? 0,
    }));
}

test.describe('sample apps (Docker)', () => {
  test('every base image and every pulled image is pinned by digest', () => {
    const baseImages = dockerfiles.flatMap(({ file, baseImages: images }) =>
      images.map((image) => `${file}: ${image}`),
    );
    expect(baseImages).toHaveLength(3);
    for (const image of baseImages) expect(image.split(': ')[1], image).toMatch(PINNED_BY_DIGEST);
    expect(pulledImages().map(([name]) => name)).toEqual(['anythingllm']);
    for (const [name, image] of pulledImages()) expect(image, name).toMatch(PINNED_BY_DIGEST);
  });

  test('both demo images are built from the same pinned commit and tagged with it', () => {
    const commits = new Set(dockerfiles.map(({ args }) => args.get('DEMO_COMMIT')));
    expect(commits.size, 'DEMO_COMMIT differs between the Dockerfiles').toBe(1);
    const [commit] = [...commits];
    expect(commit, 'DEMO_COMMIT is a full commit id').toMatch(/^[0-9a-f]{40}$/);

    const built = builtImages();
    expect(built.map(({ dockerfile }) => dockerfile).sort()).toEqual([...DOCKERFILES].sort());
    for (const { name, image } of built)
      expect(image, name).toBe(`ai-eval/${name}:${String(commit).slice(0, 7)}`);
  });

  test('ports are published on the loopback interface only, and no service gets host privileges', () => {
    expect(publishedAddresses().length).toBeGreaterThan(0);
    for (const address of publishedAddresses())
      expect(address, 'host address of a published port').toBe(LOOPBACK);
    for (const [name, service] of services) {
      expect(service.network_mode ?? 'service:', `${name}: network_mode`).toMatch(/^service:/);
      expect(service.privileged ?? false, `${name}: privileged`).toBe(false);
      expect(service.cap_add ?? [], `${name}: cap_add`).toEqual([]);
    }
  });

  test('the backend installs only hash-pinned packages, resolved as of the documented date', () => {
    const requirements = lockedRequirements();
    expect(requirements.length).toBeGreaterThan(0);
    for (const { requirement, hashes } of requirements) {
      expect(requirement, 'every requirement is pinned to one version').toMatch(/^[A-Za-z0-9._-]+==[^=\s]+$/);
      expect(hashes, `${requirement} has a hash`).toBeGreaterThan(0);
    }
    expect(excludeNewer(REQUIREMENTS_LOCK)).toBeDefined();
    expect(excludeNewer(REQUIREMENTS_IN), 'requirements.in documents the command the lock came from').toBe(
      excludeNewer(REQUIREMENTS_LOCK),
    );
    expect(read('sample-apps/cs-agents/Dockerfile.backend')).toContain(
      'pip install --require-hashes --no-deps',
    );
  });
});
