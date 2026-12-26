import es6 from '@cto.af/eslint-config/es6.js';
import ts from '@cto.af/eslint-config/ts.js';

export default [
  {
    ignores: [
      'lib/**',
      '**/*.d.ts',
    ],
  },
  ...es6,
  ...ts,
  {
    files: [
      'src/index.ts',
    ],
    rules: {
      // We are extra-careful with some inputs.
      '@typescript-eslint/no-unnecessary-type-conversion': 'off',
    },
  },
];
