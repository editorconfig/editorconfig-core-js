import * as fs from 'node:fs';
import * as path from 'node:path';

import {Minimatch, escape} from 'minimatch';
import {TokenTypes, parse_to_uint32array} from '@one-ini/wasm';
import {Buffer} from 'node:buffer';
import {isLessThan} from 'verkit';

const escapedSep = new RegExp(path.sep.replace(/\\/g, '\\\\'), 'g');
const matchOptions = {matchBase: true, dot: true};

// These are specified by the editorconfig script
export interface KnownProps {
  /**
  * Specifies the character set. Use of `utf-8-bom` is discouraged.
  */
  charset?: 'latin1' | 'utf-8' | 'utf-8-bom' | 'utf-16be' | 'utf-16le' | 'unset';

  /**
  * Specifies how line breaks are represented.
  */
  end_of_line?: 'lf' | 'crlf' | 'unset';

  /**
  * Specifies the number of columns used for each indentation level
  * and the width of soft tabs (when supported).
  *
  * If `indent_size` in the config is set to `tab`,
  * the value of this property will be:
  * - the same as the value of the {@link KnownProps.tab_width tab_width}
  * if it is specified;
  * - `tab` if it is not.
  */
  indent_size?: number | 'tab' | 'unset';

  /**
   * Specifies whether tabs or spaces should be used for indentation.
   * - `tab`: Use hard tabs for indentation,
   * filling the remainder with spaces if needed.
   * - `space`: Use spaces for indentation.
   */
  indent_style?: 'tab' | 'space' | 'unset';

  /**
  * Specifies whether a file should end with a newline character when saved.
  * - `true`: Ensure the file ends with a newline.
  * - `false`: Ensure the file does not end with a newline.
  *
  * Editors must not insert newlines in empty files
  * when saving those files, even if `insert_final_newline` = true.
  */
  insert_final_newline?: true | false | 'unset';

  /**
  * Specifies the number of columns used to represent a tab character.
  *
  * This defaults to the value of {@link KnownProps.indent_size indent_size}
  * and should not usually need to be specified.
  */
  tab_width?: number | 'unset';

  /**
   * Specifies whether all whitespace characters
   * preceding newline characters in the file should be removed.
   * - `true`: Remove all trailing whitespace before newlines.
   * - `false`: Preserve trailing whitespace.
   */
  trim_trailing_whitespace?: true | false | 'unset';
}

export interface UnknownMap {
  [index: string]: unknown;
}

export type PossibleValue = boolean | number | (string & {});

export type AddPossibleValues<T extends object> = {
  [K in keyof T]: T[K] | PossibleValue;
};

export type Props = AddPossibleValues<KnownProps> & UnknownMap;

export interface ECFile {
  name: string;
  contents?: Buffer;
}

export type SectionGlob = Minimatch | null;
export type GlobbedProps = [SectionName, Props, SectionGlob][];

export interface ProcessedFileConfig {
  root: boolean;
  name: string;
  config: GlobbedProps;
  notfound?: true;
}

export interface Visited {
  fileName: string;
  glob: string;
}

export interface Cache {
  get(path: string): ProcessedFileConfig | undefined;
  set(path: string, config: ProcessedFileConfig): this;
}

export interface ParseOptions {
  config?: string;
  version?: string;
  root?: string;
  files?: Visited[];
  cache?: Cache;
  unset?: boolean;
}

const knownPropNames: (keyof KnownProps)[] = [
  'charset',
  'end_of_line',
  'indent_size',
  'indent_style',
  'insert_final_newline',
  // 'tab_width' // This should be an integer, not a string.
  'trim_trailing_whitespace',
];
const knownProps = new Set<string>(knownPropNames);

export type SectionName = string | null;
export interface SectionBody {
  [key: string]: string;
}
export type ParseStringResult = [SectionName, SectionBody][];

/**
 * Parse a buffer using the faster one-ini WASM approach into something
 * relatively easy to deal with in JS.
 *
 * @param data UTF8-encoded bytes.
 * @returns Parsed contents.  Will be truncated if there was a parse error.
 */
export function parseBuffer(data: Buffer): ParseStringResult {
  const parsed = parse_to_uint32array(data);
  let cur: SectionBody = Object.create(null);
  const res: ParseStringResult = [[null, cur]];
  let key: string | null = null;

  for (let i = 0; i < parsed.length; i += 3) {
    switch (parsed[i] as unknown as TokenTypes) {
      case TokenTypes.Section: {
        cur = Object.create(null);
        res.push([
          data.toString('utf8', parsed[i + 1], parsed[i + 2]),
          cur,
        ]);
        break;
      }
      case TokenTypes.Key:
        key = data.toString('utf8', parsed[i + 1], parsed[i + 2]);
        break;
      case TokenTypes.Value: {
        cur[key as string] = data.toString('utf8', parsed[i + 1], parsed[i + 2]);
        break;
      }
      default: // Comments, etc.
        break;
    }
  }
  return res;
}

/**
 * Parses a string.  If possible, you should always use ParseBuffer instead,
 * since this function does a UTF16-to-UTF8 conversion first.
 *
 * @param data String to parse.
 * @returns Parsed contents.  Will be truncated if there was a parse error.
 * @deprecated Use {@link parseBuffer} instead.
 */
export function parseString(data: string): ParseStringResult {
  return parseBuffer(Buffer.from(data));
}

/**
 * Gets a list of *potential* filenames based on the path of the target
 * filename.
 *
 * @param filepath File we are asking about.
 * @param options Config file name and root directory
 * @returns List of potential fully-qualified filenames that might have configs.
 */
function getConfigFileNames(filepath: string, options: ParseOptions): string[] {
  const paths = [];
  do {
    filepath = path.dirname(filepath);
    paths.push(path.join(filepath, options.config as string));
  } while (filepath !== options.root && filepath !== path.dirname(filepath));
  return paths;
}

/**
 * Take a combined config for the target file, and tweak it slightly based on
 * which editorconfig version's rules we are using.
 *
 * @param matches Combined config.
 * @param version Editorconfig version to enforce.
 * @returns The passed-in matches object, modified in place.
 */
function processMatches(matches: Props, version?: string): Props {
  // Set indent_size to 'tab' if indent_size is unspecified and
  // indent_style is set to 'tab'.
  if (
    'indent_style' in matches &&
    matches.indent_style === 'tab' &&
    !('indent_size' in matches) &&
    !(version && isLessThan(version, '0.10.0'))
  ) {
    matches.indent_size = 'tab';
  }

  // Set tab_width to indent_size if indent_size is specified and
  // tab_width is unspecified
  if (
    'indent_size' in matches &&
    !('tab_width' in matches) &&
    matches.indent_size !== 'tab'
  ) {
    matches.tab_width = matches.indent_size;
  }

  // Set indent_size to tab_width if indent_size is 'tab'
  if (
    'indent_size' in matches &&
    'tab_width' in matches &&
    matches.indent_size === 'tab'
  ) {
    matches.indent_size = matches.tab_width;
  }

  return matches;
}

function buildFullGlob(pathPrefix: string, glob: string): Minimatch {
  switch (glob.indexOf('/')) {
    case -1:
      glob = `**/${glob}`;
      break;
    case 0:
      glob = glob.substring(1);
      break;
    default:
      break;
  }
  //
  // star_star_over_separator{1,3,5,6,9,15}
  // Skip escaped characters, so that `\**` stays a literal `*` followed by `*`.
  //
  // An empty `{}` is literal.  Escape it, or brace expansion drops it when
  // something precedes it in the path: `x/{},b}.h` expands to `x/}.h` and
  // `x/b.h`, so `{},b}.h` never matches the file of that name.
  //
  // An escaped `/` is still a path separator, but minimatch splits on `/`
  // before it reads escapes, so unescape it.  `**` followed by an escaped `/`
  // is not the `/**/` form, so it does not also match zero directories.
  glob = glob.replace(/\\.|\*\*(?:\\\/)?|\{\}/g, m => {
    switch (m) {
      case '**':
        return '{*,**/**/**}';
      case '**\\/':
        return '*/**/';
      case '{}':
        return '\\{\\}';
      case '\\/':
        return '/';
      default:
        return m;
    }
  });

  // EditorConfig only has integer ranges, but brace expansion follows bash,
  // which also expands letter ranges like `{a..c}`.  Keep those literal.
  glob = glob.replace(/\\.|\{[^\\{},]*\}/g, m => (
    /^\{[a-zA-Z]\.\.[a-zA-Z](?:\.\.-?\d+)?\}$/.test(m) ?
      `\\{${m.slice(1, -1)}\\}` :
      m
  ));

  // NOT path.join.  Must stay in forward slashes.
  return new Minimatch(`${pathPrefix}/${glob}`, matchOptions);
}

/**
 * Normalize the properties read from a config file so that their key names
 * are lowercased for the known properties, and their values are parsed into
 * the correct JS types if possible.
 *
 * @param options
 * @returns
 */
function normalizeProps(options: SectionBody): Props {
  const props: Props = Object.create(null);
  for (const key in options) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      const value = options[key];
      const key2 = key.toLowerCase();
      // All of the values for the known props are lowercase.
      const str = knownProps.has(key2) ?
        String(value).toLowerCase() :
        String(value);
      let value2: unknown = str;
      try {
        value2 = JSON.parse(str);
      } catch (_e) {
        // Ignored
      }
      if (typeof value2 === 'undefined' || value2 === null) {
        //
        // null and undefined are values specific to JSON (no special meaning
        // in editorconfig) & should just be returned as regular strings.
        value2 = str;
      }
      props[key2] = value2;
    }
  }
  return props;
}

/**
 * Section globs are matched against paths that are already relative to the
 * directory holding the `.editorconfig` file, so no glob can ever refer to a
 * parent directory.  The glob engines do not resolve a `..` component against
 * that path though; they let it consume any one directory level.  That makes a
 * section such as `[dir/../x.c]` match `x.c` sitting next to the config file,
 * even though `x.c` is not inside `dir`.  Detect those components so the
 * section can be rejected.
 *
 * @param glob Section name, as written in the config file.
 * @returns True if the glob has an unescaped `..` path component.
 */
function hasParentDirComponent(glob: string): boolean {
  return glob.split('/').some(part => {
    let name = '';
    for (let i = 0; i < part.length; i++) {
      if (part[i] === '\\') {
        // A backslash escapes the next character, so it is a literal.
        i++;
      } else {
        name += part[i];
      }
    }
    return name === '..';
  });
}

/**
 * Build the matcher for a single section of a config file.
 *
 * The global section has no name and never matches a file, and a section whose
 * glob names a parent directory cannot match a file below the config's own
 * directory, so both get no matcher at all.
 *
 * @param pathPrefix Escaped path of the directory holding the config file.
 * @param name Section name, as written in the config file.
 * @returns The section's matcher, or null if it cannot match anything.
 */
function buildSectionGlob(pathPrefix: string, name: SectionName): SectionGlob {
  if (!name || hasParentDirComponent(name)) {
    return null;
  }
  return buildFullGlob(pathPrefix, name);
}

/**
 * Take the contents of a config file, and prepare it for use.  If a cache is
 * provided, the result will be stored there.  As such, all of the higher-CPU
 * work that is per-file should be done here.
 *
 * @param filepath The fully-qualified path of the file.
 * @param contents The contents as read from that file.
 * @param options Access to the cache.
 * @returns Processed file with globs pre-computed.
 */
function processFileContents(
  filepath: string,
  contents: Buffer | undefined,
  options: ParseOptions
): ProcessedFileConfig {
  let res: ProcessedFileConfig | undefined = undefined;
  // eslint-disable-next-line no-negated-condition
  if (!contents) {
    // Negative cache
    res = {
      root: false,
      notfound: true,
      name: filepath,
      config: [[null, Object.create(null), null]],
    };
  } else {
    let pathPrefix = path.dirname(filepath);

    if (path.sep !== '/') {
      // Windows-only
      pathPrefix = pathPrefix.replace(escapedSep, '/');
    }

    // Use minimatch's escape() with bracket escaping for the path prefix.
    pathPrefix = escape(pathPrefix, {windowsPathsNoEscape: true});
    pathPrefix = pathPrefix.replace(/^#/, '[#]');

    const globbed: GlobbedProps = parseBuffer(contents).map(([name, body]) => [
      name,
      normalizeProps(body),
      buildSectionGlob(pathPrefix, name),
    ]);

    res = {
      // Global section: globbed[0].  Only `true`, in any case, makes a root.
      root: String(globbed[0][1].root).toLowerCase() === 'true',
      name: filepath,
      config: globbed,
    };
  }
  if (options.cache) {
    options.cache.set(filepath, res);
  }
  return res;
}

/**
 * Reads of config files that are in progress, per cache, so that concurrent
 * lookups of the same file share one read.  Entries are removed once the read
 * settles; the finished result lives in the cache.
 */
const pendingConfigs = new WeakMap<
  Cache,
  Map<string, Promise<ProcessedFileConfig>>
>();

/**
 * Read a config file's contents from disk, process, and insert into the cache
 * (if configured).
 *
 * @param filepath The fully-qualified path of the config file.
 * @param options Access to the cache, if configured.
 * @returns The processed file.
 */
async function readConfig(
  filepath: string,
  options: ParseOptions
): Promise<ProcessedFileConfig> {
  const contents = await new Promise<Buffer | undefined>(resolve => {
    fs.readFile(filepath, (_, buf) => {
      // Ignore errors.  contents will be undefined
      // Perhaps only file-not-found should be ignored?
      resolve(buf);
    });
  });
  return processFileContents(filepath, contents, options);
}

/**
 * Get a file from the cache, or read its contents from disk, process, and
 * insert into the cache (if configured).  If the cache is configured,
 * concurrent calls for the same file share one read.
 *
 * @param filepath The fully-qualified path of the config file.
 * @param options Access to the cache, if configured.
 * @returns The processed file, or undefined if there was an error reading it.
 */
async function getConfig(
  filepath: string,
  options: ParseOptions
): Promise<ProcessedFileConfig> {
  if (!options.cache) {
    return readConfig(filepath, options);
  }
  const cached = options.cache.get(filepath);
  if (cached) {
    return cached;
  }
  let pending = pendingConfigs.get(options.cache);
  let config: Promise<ProcessedFileConfig> | undefined = undefined;
  if (pending) {
    config = pending.get(filepath);
  } else {
    pending = new Map();
    pendingConfigs.set(options.cache, pending);
  }
  if (!config) {
    config = readConfig(filepath, options);
    pending.set(filepath, config);
    try {
      // Reminder: this returns immediately with a promise, and the finally
      // block doesn't fire until the promise is settled.
      return await config;
    } finally {
      pending.delete(filepath);
    }
  }
  return config;
}

/**
 * Get a file from the cache, or read its contents from disk, process, and
 * insert into the cache (if configured).  Synchronous.
 *
 * @param filepath The fully-qualified path of the config file.
 * @param options Access to the cache, if configured.
 * @returns The processed file, or undefined if there was an error reading it.
 */
function getConfigSync(
  filepath: string,
  options: ParseOptions
): ProcessedFileConfig {
  if (options.cache) {
    const cached = options.cache.get(filepath);
    if (cached) {
      return cached;
    }
  }
  let contents: Buffer | undefined = undefined;
  try {
    contents = fs.readFileSync(filepath);
  } catch (_) {
    // Ignore errors
    // Perhaps only file-not-found should be ignored
  }
  return processFileContents(filepath, contents, options);
}

/**
 * Get all of the possibly-existing config files, stopping when one is marked
 * root=true.
 *
 * @param files List of potential files
 * @param options Access to cache if configured
 * @returns List of processed configs for existing files
 */
async function getAllConfigs(
  files: string[],
  options: ParseOptions
): Promise<ProcessedFileConfig[]> {
  const configs: ProcessedFileConfig[] = [];
  for (const file of files) {
    const config = await getConfig(file, options);
    if (!config.notfound) {
      configs.push(config);
      if (config.root) {
        break;
      }
    }
  }
  return configs;
}

/**
 * Get all of the possibly-existing config files, stopping when one is marked
 * root=true.  Synchronous.
 *
 * @param files List of potential files
 * @param options Access to cache if configured
 * @returns List of processed configs for existing files
 */
function getAllConfigsSync(
  files: string[],
  options: ParseOptions
): ProcessedFileConfig[] {
  const configs: ProcessedFileConfig[] = [];
  for (const file of files) {
    const config = getConfigSync(file, options);
    if (!config.notfound) {
      configs.push(config);
      if (config.root) {
        break;
      }
    }
  }
  return configs;
}

/**
 * Normalize the options passed in to the publicly-visible functions.
 *
 * @param filepath The name of the target file, relative to process.cwd().
 * @param options Potentially-incomplete options.
 * @returns The fully-qualified target file name and the normalized options.
 */
function opts(filepath: string, options: ParseOptions = {}): [
  fileName: string,
  normalizedOptions: ParseOptions,
] {
  const resolvedFilePath = path.resolve(filepath);
  return [
    resolvedFilePath,
    {
      config: options.config || '.editorconfig',
      version: options.version,
      root: path.resolve(options.root || path.parse(resolvedFilePath).root),
      files: options.files,
      cache: options.cache,
      unset: options.unset,
    },
  ];
}

/**
 * For any pair, a value of `unset` removes the effect of that pair, even if
 * it has been set before.  This method modifies the properties object in
 * place to remove any property that has a value of `unset`.
 *
 * @param props Properties object to modify.
 */
export function unset(props: Props): void {
  const keys = Object.keys(props);
  for (const k of keys) {
    if (props[k] === 'unset') {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete props[k];
    }
  }
}

/**
 * Combine the pre-parsed results of all matching config file sections, in
 * order.
 *
 * @param filepath The target file path
 * @param configs All of the found config files, up to the root
 * @param options Adds to `options.files` if it exists
 * @returns Combined properties
 */
function combine(
  filepath: string,
  configs: ProcessedFileConfig[],
  options: ParseOptions
): Props {
  const ret = configs.reverse().reduce((props: Props, processed) => {
    for (const [name, body, glob] of processed.config) {
      if (glob?.match(filepath)) {
        Object.assign(props, body);
        if (options.files) {
          options.files.push({
            fileName: processed.name,
            glob: name as string,
          });
        }
      }
    }
    return props;
  }, Object.create(null));

  if (options.unset) {
    unset(ret);
  }

  return processMatches(ret, options.version);
}

/**
 * Low-level interface, which exists only for backward-compatibility.
 * Deprecated.
 *
 * @param filepath The name of the target file, relative to process.cwd().
 * @param files A list of objects describing the files.
 * @param options All options
 * @returns The properties found for filepath
 * @deprecated
 */
export function parseFromFilesSync(
  filepath: string,
  files: ECFile[],
  options: ParseOptions = {}
): Props {
  const [resolvedFilePath, processedOptions] = opts(filepath, options);
  const configs = [];
  for (const ecf of files) {
    let cfg: ProcessedFileConfig | undefined = undefined;
    if (!options.cache || !(cfg = options.cache.get(ecf.name))) { // Single "="!
      cfg = processFileContents(ecf.name, ecf.contents, processedOptions);
    }
    if (!cfg.notfound) {
      configs.push(cfg);
    }
    if (cfg.root) {
      break;
    }
  }

  return combine(resolvedFilePath, configs, processedOptions);
}

/**
 * Low-level interface, which exists only for backward-compatibility.
 * Deprecated.
 *
 * @param filepath The name of the target file, relative to process.cwd().
 * @param files A promise for a list of objects describing the files.
 * @param options All options
 * @returns The properties found for filepath
 * @deprecated
 */
export async function parseFromFiles(
  filepath: string,
  files: Promise<ECFile[]>,
  options: ParseOptions = {}
): Promise<Props> {
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  return parseFromFilesSync(filepath, await files, options);
}

/**
 * Find all of the properties from matching sections in config files in the
 * same directory or toward the root of the filesystem.
 *
 * @param filepath The target file name, relative to process.cwd().
 * @param options All options
 * @returns Combined properties for the target file
 */
export async function parse(
  filepath: string,
  options: ParseOptions = {}
): Promise<Props> {
  const [resolvedFilePath, processedOptions] = opts(filepath, options);
  const filepaths = getConfigFileNames(resolvedFilePath, processedOptions);
  const configs = await getAllConfigs(filepaths, processedOptions);
  return combine(resolvedFilePath, configs, processedOptions);
}

/**
 * Find all of the properties from matching sections in config files in the
 * same directory or toward the root of the filesystem.  Synchronous.
 *
 * @param filepath The target file name, relative to process.cwd().
 * @param options All options
 * @returns Combined properties for the target file
 */
export function parseSync(
  filepath: string,
  options: ParseOptions = {}
): Props {
  const [resolvedFilePath, processedOptions] = opts(filepath, options);
  const filepaths = getConfigFileNames(resolvedFilePath, processedOptions);
  const configs = getAllConfigsSync(filepaths, processedOptions);
  return combine(resolvedFilePath, configs, processedOptions);
}

/**
 * I think this may be of limited utility at the moment, but I need something
 * like this for testing.  As such, the interface of this may change without
 * warning.
 *
 * Something this direction may be better for editors than the caching bits
 * we've got today, but that will need some thought.
 *
 * @param options All options.  root will be process.cwd if not specified.
 * @param buffers 1 or more Buffers that have .editorconfig contents.
 * @returns Function that can be called multiple times for different paths.
 * @private
 */
export function matcher(
  options: ParseOptions,
  ...buffers: Buffer[]
): (filepath: string) => Props {
  const [_fileName, processedOptions] = opts('', options);
  const configs = buffers.map((buf, i) => processFileContents(
    path.join(processedOptions.root as string, `buffer-${i}`),
    buf,
    processedOptions
  ));
  return (filepath: string) => {
    const resolvedFilePath = path.resolve(filepath);
    return combine(resolvedFilePath, configs, processedOptions);
  };
}
