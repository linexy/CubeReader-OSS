import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const workflow = readFileSync(
  new URL('../../.github/workflows/docker-release.yml', import.meta.url),
  'utf8',
);

it('pins deployment defaults and current documentation to the manifest release', () => {
  const read = (relative: string) =>
    readFileSync(new URL(`../../${relative}`, import.meta.url), 'utf8');
  const image = 'cubereader-oss:local';
  expect(read('.env.example').match(/^CUBEREADER_IMAGE=(.+)$/m)?.[1]).toBe(image);
  expect(read('docker-compose.yml').match(/image: \$\{CUBEREADER_IMAGE:-([^}]+)\}/)?.[1]).toBe(
    image,
  );
});

function runStep(name: string, globals: Record<string, unknown>): Promise<void> {
  const step = workflow.split(`      - name: ${name}\n`)[1]?.split(/\n {6}- /)[0];
  const script = step?.split('          script: |\n')[1]?.split(/\n(?= {0,11}\S)/)[0];
  if (!script) throw new Error(`Missing release script: ${name}`);
  return runInNewContext(`(async () => {\n${script.replace(/^ {12}/gm, '')}\n})()`, globals, {
    timeout: 1000,
  }) as Promise<void>;
}

const repo = { owner: 'linexy', repo: 'CubeReader' };
const beforePublish = 'Check public package before publishing';
const afterPublish = 'Verify public package visibility';

function checkPackage(step: string, data: Record<string, unknown>, status?: number) {
  return runStep(step, {
    context: { repo },
    core: { info: vi.fn() },
    github: {
      rest: {
        packages: {
          getPackageForUser: status
            ? vi.fn().mockRejectedValue({ status })
            : vi.fn().mockResolvedValue({ data }),
        },
      },
    },
  });
}

describe.each([beforePublish, afterPublish])('%s', (step) => {
  it('accepts the public GHCR package used for anonymous deployment', async () => {
    await expect(
      checkPackage(step, {
        name: 'cubereader',
        visibility: 'public',
        repository: { full_name: 'linexy/CubeReader' },
      }),
    ).resolves.toBe(undefined);
  });

  it('accepts the public GHCR response that omits repository metadata', async () => {
    await expect(checkPackage(step, { name: 'cubereader', visibility: 'public' })).resolves.toBe(
      undefined,
    );
  });

  it('accepts the expected repository when metadata is present', async () => {
    await expect(
      checkPackage(step, {
        name: 'cubereader',
        visibility: 'public',
        repository: { full_name: 'linexy/CubeReader' },
      }),
    ).resolves.toBe(undefined);
  });

  it('rejects a private package and an explicitly different repository', async () => {
    await expect(checkPackage(step, { visibility: 'private' })).rejects.toThrow(/private/);
    await expect(
      checkPackage(step, {
        visibility: 'public',
        repository: { full_name: 'linexy/another-repository' },
      }),
    ).rejects.toThrow(/different repository/);
  });

  it('does not treat authorization or server failures as a new package', async () => {
    for (const status of [401, 403, 500]) {
      await expect(checkPackage(step, {}, status)).rejects.toEqual({ status });
    }
  });
});

it('allows a missing package only before the first publication', async () => {
  await expect(checkPackage(beforePublish, {}, 404)).resolves.toBe(undefined);
  await expect(checkPackage(afterPublish, {}, 404)).rejects.toEqual({ status: 404 });
});

function releaseGate() {
  const releaseSha = 'a'.repeat(40);
  const mainSha = 'b'.repeat(40);
  const getReleaseByTag = vi.fn().mockResolvedValue({
    data: { draft: false, published_at: '2026-09-10T00:00:00Z' },
  });
  const getCommit = vi.fn().mockResolvedValue({ data: { sha: releaseSha } });
  const getRepository = vi.fn().mockResolvedValue({
    data: { private: true, default_branch: 'main' },
  });
  const listWorkflowRuns = vi.fn().mockResolvedValue({
    data: {
      workflow_runs: [{ head_sha: releaseSha, status: 'completed', conclusion: 'success' }],
    },
  });
  const setOutput = vi.fn();
  const context = {
    repo,
    eventName: 'workflow_dispatch',
    sha: mainSha,
    payload: { inputs: { tag: 'v0.01' } },
  };
  const run = () =>
    runStep('Validate release metadata', {
      context,
      core: { setOutput, info: vi.fn() },
      github: {
        rest: {
          repos: { get: getRepository, getReleaseByTag, getCommit },
          actions: { listWorkflowRuns },
        },
      },
      require: (name: string) => {
        if (name === 'node:fs')
          return {
            readFileSync: () => JSON.stringify({ version: '0.0.1', releaseTag: 'v0.01' }),
          };
        if (name === 'node:child_process') return { execFileSync: () => releaseSha };
        throw new Error(`Unexpected module: ${name}`);
      },
    });
  return {
    run,
    releaseSha,
    mainSha,
    context,
    setOutput,
    getReleaseByTag,
    getCommit,
    getRepository,
    listWorkflowRuns,
  };
}

it('manual recovery builds the published tag directly without checking CI', async () => {
  const gate = releaseGate();
  await gate.run();
  expect(gate.getReleaseByTag).toHaveBeenCalledWith({ ...repo, tag: 'v0.01' });
  expect(gate.listWorkflowRuns).not.toHaveBeenCalled();
  expect(gate.setOutput).toHaveBeenCalledWith('sha', gate.releaseSha);
  expect(gate.setOutput).not.toHaveBeenCalledWith('sha', gate.mainSha);
});

it('accepts the published release event for the checked-out commit', async () => {
  const gate = releaseGate();
  Object.assign(gate.context, {
    eventName: 'release',
    sha: gate.releaseSha,
    payload: { release: { tag_name: 'v0.01' } },
  });
  await gate.run();
  expect(gate.setOutput).toHaveBeenCalledWith('tag', 'v0.01');
  expect(gate.setOutput).toHaveBeenCalledWith('sha', gate.releaseSha);
});

it('rejects manual publication of a draft release', async () => {
  const gate = releaseGate();
  gate.getReleaseByTag.mockResolvedValue({ data: { draft: true, published_at: null } });
  await expect(gate.run()).rejects.toThrow('Only published releases');
});

it('rejects a tag moved after checkout and an automatic event from a different commit', async () => {
  const moved = releaseGate();
  moved.getCommit.mockResolvedValue({ data: { sha: moved.mainSha } });
  await expect(moved.run()).rejects.toThrow('Release tag moved');
  const automatic = releaseGate();
  automatic.context.eventName = 'release';
  await expect(automatic.run()).rejects.toThrow('Release tag moved');
});
