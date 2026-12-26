import 'chai/register-should.js';
import {PassThrough, Readable} from 'node:stream';
import type {Props} from './index.js';
import cli from './cli.js';

interface Results {
  props?: Props[];
  stdout: string;
  stderr: string;
  err?: unknown;
}

async function execStdin(
  stdin: string[],
  ...args: string[]
): Promise<Results> {
  const out: string[] = [];
  const err: string[] = [];

  const res: Results = {
    stdout: '',
    stderr: '',
  };

  try {
    res.props = await cli(['node', 'editorconfig', ...args], {
      writeOut(s: string) {
        out.push(s);
      },
      writeErr(s: string) {
        err.push(s);
      },
    }, Readable.from(stdin));
  } catch (er) {
    res.err = er;
  }
  if (out.length) {
    res.stdout = out.join('');
  }
  if (err.length) {
    res.stderr = err.join('');
  }
  return res;
}

function exec(...args: string[]): Promise<Results> {
  return execStdin([], ...args);
}

function headers(res: Results): string[] {
  return res.stdout.split('\n').filter(line => line.startsWith('['));
}

describe('Command line interface', () => {
  it('helps', async () => {
    const res = await exec('--help');
    res.stdout.should.match(/^Usage:/);
  });

  it('Lists files', async () => {
    const res = await exec('foo.md', '--files');
    res.stdout.trim().should.match(/\.editorconfig \[\*\.md\]$/);
  });

  it('Lists multiple files', async () => {
    const res = await exec('foo.md', 'bar.js', '--files');
    res.stdout.should.match(/^\[foo\.md\]/);
    res.stdout.trim().should.match(/\.editorconfig \[\*\]$/);
  });

  it('reads paths from stdin', async () => {
    const res = await execStdin(['foo.', 'md\nbar.js\n'], '-', '--files');
    res.stdout.should.match(
      /^\[foo\.md\]\n[^[]+\[\*\]\n[^[]+\[\*\.md\]\n\[bar\.js\]\n[^[]+\[\*\]\n$/
    );
  });

  it('names a single path read from stdin', async () => {
    const res = await execStdin(['foo.md'], '-');
    res.stdout.should.match(/^\[foo\.md\]\nindent_style=space\n/);
  });

  it('ignores blank lines and outer whitespace in stdin', async () => {
    const res = await execStdin(['\r\n  foo.md \r\n\n a b.js\r\n'], '-');
    headers(res).should.eql(['[foo.md]', '[a b.js]']);
  });

  it('mixes path arguments and stdin', async () => {
    const res = await execStdin(['a.js\nb.js\n'], 'x.md', '-', 'y.md', '-');
    headers(res).should.eql([
      '[x.md]',
      '[a.js]',
      '[b.js]',
      '[y.md]',
    ]);
  });

  it('prints nothing for an empty stdin', async () => {
    const res = await execStdin([], '-');
    res.stdout.should.equal('');
  });

  it('handles each line of stdin before stdin ends', async () => {
    const stdin = new PassThrough();
    const waiting = new Map<string, () => void>();
    const written = (header: string): Promise<void> => new Promise(resolve => {
      waiting.set(header, resolve);
    });
    const props = cli(['node', 'editorconfig', '-'], {
      writeOut(s: string) {
        waiting.get(s)?.();
      },
    }, stdin);

    const first = written('[foo.md]\n');
    stdin.write('foo.');
    stdin.write('md\nbar');
    await first;

    const second = written('[bar.js]\n');
    stdin.write('.js\n');
    await second;

    stdin.end('last.md');
    (await props).length.should.equal(3);
  });
});
