import 'chai/register-should.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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
      /^\[foo\.md\]\n[^[]+\[\*\]\n[^[]+\[\*\.md\]\n\n\[bar\.js\]\n[^[]+\[\*\]\n\n$/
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

  it('ends only the results for paths from stdin with an empty line', async () => {
    const res = await execStdin(['a.js\n'], 'x.md', '-', 'y.md');
    const [stdin, args, ...rest] = res.stdout.split('\n\n');
    headers({...res, stdout: stdin}).should.eql(['[x.md]', '[a.js]']);
    args.should.match(/^\[y\.md\]\n/);
    rest.should.eql([]);
  });

  it('keeps a value with line breaks on one line', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editorconfig-'));
    try {
      fs.writeFileSync(
        path.join(dir, '.editorconfig'),
        'root=true\n[*]\na="x\\n\\ny=z"\nb=["\\r"]\nc="d"\n'
      );
      const file = path.join(dir, 'foo.md');
      const res = await execStdin([file], '-');
      res.stdout.should.equal(
        `[${file}]\na="x\\n\\ny=z"\nb=["\\r"]\nc=d\n\n`
      );
    } finally {
      fs.rmSync(dir, {recursive: true});
    }
  });

  it('prints nothing for an empty stdin', async () => {
    const res = await execStdin([], '-');
    res.stdout.should.equal('');
  });

  it('handles each line of stdin before stdin ends', async () => {
    const stdin = new PassThrough();
    let out = '';
    let done: (result: string) => void;
    // Like a program that uses the CLI: read up to the empty line.
    const nextResult = (): Promise<string> => new Promise(resolve => {
      done = resolve;
    });
    const props = cli(['node', 'editorconfig', '-'], {
      writeOut(s: string) {
        out += s;
        if (out.endsWith('\n\n')) {
          done(out);
          out = '';
        }
      },
    }, stdin);

    const first = nextResult();
    stdin.write('foo.');
    stdin.write('md\nbar');
    (await first).should.match(/^\[foo\.md\]\nindent_style=space\n/);

    const second = nextResult();
    stdin.write('.js\n');
    (await second).should.match(/^\[bar\.js\]\nindent_style=space\n/);

    stdin.end('last.md');
    (await props).length.should.equal(3);
  });
});
