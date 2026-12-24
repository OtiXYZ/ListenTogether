import { execFileSync } from 'node:child_process';

// Never publish the builder's user/group names, IDs or macOS extended metadata.
export function createArchive(archive, directory, name) {
  const bsd = /^bsdtar\b/.test(execFileSync('tar', ['--version'], { encoding: 'utf8' }));
  const options = bsd
    ? ['--uid', '0', '--gid', '0', '--no-acls', '--no-fflags', '--no-xattrs', '--no-mac-metadata']
    : ['--owner=0', '--group=0'];
  execFileSync('tar', ['--numeric-owner', ...options, '-czf', archive, '-C', directory, name], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
}
