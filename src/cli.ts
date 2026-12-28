import * as editorconfig from './index.js';
import {Command, type OutputConfiguration} from 'commander';
import type {Readable} from 'node:stream';
import {createInterface} from 'node:readline';
import pkg from '../package.json';

/**
 * Default output routine, goes to stdout.
 *
 * @param s String to output
 */
function writeStdOut(s: string): void {
  process.stdout.write(s);
}

/**
 * Convert a property value to text for the output.  A quoted value can contain
 * line breaks (`"a\nb"`).  Keep such a value in its quoted form, so that it
 * can't look like another property or the end of a result.
 *
 * @param value Property value.
 * @returns Text without line breaks.
 */
function oneLine(value: unknown): string {
  const str = String(value);
  return /[\r\n]/.test(str) ? JSON.stringify(value) : str;
}

interface FilePath {
  filePath: string;
  fromStdin: boolean;
}

/**
 * Generate the file paths to process.  The first `-` is replaced by the paths
 * on stdin, one per line, each available as soon as its line is complete.
 * Like the C core, ignore blank lines and the whitespace around a path.
 *
 * @param args File arguments from the command line.
 * @param stdin Stream to read paths from.
 * @yields The paths, in order.
 */
async function *filePaths(
  args: string[],
  stdin: Readable = process.stdin
): AsyncGenerator<FilePath> {
  let stdinRead = false;
  for (const arg of args) {
    if (arg !== '-') {
      yield {filePath: arg, fromStdin: false};
    } else if (!stdinRead) {
      // The first `-` reads all of stdin, so any later one adds no paths.
      stdinRead = true;
      for await (const line of createInterface({input: stdin})) {
        const filePath = line.trim();
        if (filePath) {
          yield {filePath, fromStdin: true};
        }
      }
    }
  }
}

/**
 * Command line interface for editorconfig.  Pulled out into a separate module
 * to make it easier to test.
 *
 * @param args Usually process.argv.  Note that the first two parameters are
 * usually 'node' and 'editorconfig'
 * @param testing If testing, you may pass in a Commander OutputConfiguration
 * so that you can capture stdout and stderror.  If `testing` is provided,
 * this routine will throw an error instead of calling `process.exit`.
 * @param stdin Stream to read paths from if one of the file arguments is `-`.
 * Defaults to `process.stdin`.
 * @returns An array of combined properties, one for each file.
 */
export default async function cli(
  args: string[],
  testing?: OutputConfiguration,
  stdin?: Readable
): Promise<editorconfig.Props[]> {
  const program = new Command();

  let writeOut = writeStdOut;

  if (testing) {
    if (testing.writeOut) {
      ({writeOut} = testing);
    }
    program.configureOutput(testing);
    program.exitOverride();
  }

  program.version(
    `EditorConfig Node.js Core Version ${pkg.version}`,
    '-v, --version',
    'Display version information'
  )
    .showHelpAfterError()
    .argument(
      '<FILEPATH...>',
      'Files to find configuration for.  Can be a hyphen (-) if you want path(s) to be read from stdin.'
    )
    .option('-f <path>', 'Specify conf filename other than \'.editorconfig\'')
    .option('-b <version>', 'Specify version (used by devs to test compatibility)')
    .option('--files', 'Output file names that contributed to the configuration, rather than the configuation itself')
    .option('--unset', 'Remove all properties whose final value is \'unset\'')
    .parse(args);

  const opts = program.opts();
  const cache = new Map<string, editorconfig.ProcessedFileConfig>();
  // Like the C core, always name the files that were read from stdin.
  const header = program.args.length > 1 || program.args.includes('-');
  const parsed: editorconfig.Props[] = [];

  // Process sequentially so caching works
  for await (const {filePath, fromStdin} of filePaths(program.args, stdin)) {
    const visited: editorconfig.Visited[] | undefined =
      opts.files ? [] : undefined;
    const props = await editorconfig.parse(filePath, {
      config: opts.f as string,
      version: opts.b as string,
      files: visited,
      cache,
      unset: Boolean(opts.unset),
    });
    parsed.push(props);

    if (header) {
      writeOut(`[${filePath}]\n`);
    }
    if (visited) {
      for (const v of visited) {
        writeOut(`${v.fileName} [${v.glob}]\n`);
      }
    } else {
      for (const [key, value] of Object.entries(props)) {
        writeOut(`${key}=${oneLine(value)}\n`);
      }
    }
    if (fromStdin) {
      // Tell a program that waits for this result that it is complete.
      writeOut('\n');
    }
  }
  return parsed;
}
