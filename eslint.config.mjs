// @ts-check

import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier/flat';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import noctcoreArchitecture from '@noctcore/eslint-plugin-architecture';
import noctcoreCodeQuality from '@noctcore/eslint-plugin-code-quality';
import noctcoreContracts from '@noctcore/eslint-plugin-contracts';
import noctcoreReact from '@noctcore/eslint-plugin-react';

// Files where a hard process exit is legitimate (the server entrypoints and
// repo scripts).
const PROCESS_EXIT_ALLOWLIST = ['**/apps/server/**', '**/scripts/**', '**/tools/**'];

// Feature folders migrated to the per-component (folder-per-component) convention.
// The Tier C architecture rules apply as `error` only to these; add one entry per
// migration PR to widen the scope. Everything else keeps the recommended `off`.
const MIGRATED_COMPONENT_FEATURES = [
  'companion',
  'downloads',
  'debug',
  'favorites',
  'lyrics',
  'playlist-import',
  'smart-playlists',
  'mixes',
  'library',
  'playlists',
  'search',
  'history',
  'radio',
  'splash',
  'now-playing',
  'overview',
  'onboarding',
  'player',
  'settings',
  'shared',
];
const MIGRATED_FEATURES_BRACE = `{${MIGRATED_COMPONENT_FEATURES.join(',')}}`;
const MIGRATED_COMPONENTS_GLOB = `apps/web/src/components/${MIGRATED_FEATURES_BRACE}/**`;
// Feature-root shared modules (data/util .ts like mixDefinitions, historyUtils,
// and the feature barrel index.ts) are not components — the Tier C arch rules,
// e.g. interface-prefix-i, target component contracts, not domain models.
const MIGRATED_FEATURE_ROOT_FILES = `apps/web/src/components/${MIGRATED_FEATURES_BRACE}/*.ts`;

// Composition-root features assemble sibling features by design — a view that
// renders the player, lyrics panel, settings cards, splash scene, etc. Every
// Tier C rule applies to them EXCEPT no-cross-feature-imports, which exists to
// keep *leaf* features decoupled; applying it here would wrongly forbid the
// app's view-assembly layer from composing the features it exists to compose.
const COMPOSITION_ROOT_FEATURES = ['now-playing', 'overview', 'onboarding', 'settings', 'shared'];
const COMPOSITION_ROOTS_BRACE = `{${COMPOSITION_ROOT_FEATURES.join(',')}}`;
const COMPOSITION_ROOTS_GLOB = `apps/web/src/components/${COMPOSITION_ROOTS_BRACE}/**`;

export default defineConfig(
  eslint.configs.recommended,
  tseslint.configs.recommended,
  eslintConfigPrettier,
  {
    plugins: {
      'noctcore-architecture': noctcoreArchitecture,
      'noctcore-code-quality': noctcoreCodeQuality,
      'noctcore-contracts': noctcoreContracts,
      'noctcore-react': noctcoreReact,
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2022,
      },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      // Custom @noctcore/eslint-plugin-* rules. Severity is 'error' or 'off',
      // never 'warn' (enforced by the eslint-config-no-warn meta-rule).
      'noctcore-code-quality/no-narration-comments': 'error',
      'noctcore-contracts/no-error-stringify': 'error',
      'noctcore-code-quality/no-template-trim-empty-ternary': 'error',
      'noctcore-react/props-must-be-visual': 'error',
      'noctcore-code-quality/no-process-exit': ['error', { allowIn: PROCESS_EXIT_ALLOWLIST }],
      'noctcore-code-quality/no-historical-comments': 'error',
      'noctcore-code-quality/no-pr-reference-comments': 'error',
      // Dormant rules (present but disabled: high churn or missing prerequisite).
      'noctcore-code-quality/prefer-early-return': 'off',
      'noctcore-code-quality/interface-prefix-i': 'off',
      'noctcore-contracts/no-direct-process-env': 'off',
      'noctcore-code-quality/no-bare-date-now': 'off',
    },
  },
  // no-focused-tests is scoped to test files only.
  {
    files: ['**/*.{test,spec}.{ts,tsx}', '**/test/**/*.{ts,tsx}', '**/e2e/**/*.{ts,tsx}'],
    rules: {
      'noctcore-code-quality/no-focused-tests': 'error',
    },
  },
  // React + React Hooks, scoped to the renderer (apps/web).
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: {
      react,
      'react-hooks': reactHooks,
    },
    settings: {
      // Pinned, not 'detect': eslint-plugin-react@7's 'detect' path calls the
      // ESLint-9-removed context.getFilename(), which throws under ESLint 10.
      // An explicit semver skips detection. apps/web runs React 19.
      react: { version: '19.2' },
    },
    rules: {
      ...react.configs.flat.recommended.rules,
      ...react.configs.flat['jsx-runtime'].rules,
      // TS owns prop types and the JSX transform is automatic.
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      // `cmdk-input-wrapper` is a required attribute of the cmdk primitive.
      'react/no-unknown-property': ['error', { ignore: ['cmdk-input-wrapper'] }],
      // Correctness — should be clean. exhaustive-deps would be noisy, so it
      // ships 'off' (backlog); that also keeps eslint-config-no-warn satisfied.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
  // React + React Hooks for the Expo app (apps/mobile), same baseline as the
  // renderer above.
  {
    files: ['apps/mobile/**/*.{ts,tsx}'],
    plugins: {
      react,
      'react-hooks': reactHooks,
    },
    settings: {
      // Expo SDK 57 pins React 19.2.
      react: { version: '19.2' },
    },
    rules: {
      ...react.configs.flat.recommended.rules,
      ...react.configs.flat['jsx-runtime'].rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'off',
      // Metro does not tree-shake, so an import from the package root bundles
      // and evaluates every icon at startup, not just the one used.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'lucide-react-native',
              message:
                "Import one icon per module: import Play from 'lucide-react-native/icons/play'.",
            },
          ],
        },
      ],
    },
  },
  // Component-architecture rules (Tier C), scoped to migrated feature folders.
  // The glob widens one feature per migration PR — see MIGRATED_COMPONENT_FEATURES.
  {
    files: [`${MIGRATED_COMPONENTS_GLOB}/*.{ts,tsx}`],
    ignores: [`${MIGRATED_COMPONENTS_GLOB}/*.{stories,test}.{ts,tsx}`, MIGRATED_FEATURE_ROOT_FILES],
    rules: {
      'noctcore-architecture/component-folder-structure': ['error', { requireOwnFolder: true }],
      'noctcore-architecture/index-must-reexport-default': 'error',
      'noctcore-react/no-state-in-component-body': 'error',
      'noctcore-react/no-jsx-computation': 'error',
      // shared = cross-feature escape hatch; ui = shadcn primitives (skipped dir);
      // companion = the resident sprite, perched across player/now-playing/
      // sanctuary by design (research-visual Part 2).
      'noctcore-architecture/no-cross-feature-imports': [
        'error',
        { sharedFeatures: ['shared', 'ui', 'companion'] },
      ],
      // The published default checks only the .ts buckets; the .tsx forms
      // count too.
      'noctcore-react/max-hooks-per-file': [
        'error',
        {
          fileSuffixes: [
            '.hooks.ts',
            '.hooks.tsx',
            '.queries.ts',
            '.queries.tsx',
            '.mutations.ts',
            '.mutations.tsx',
          ],
        },
      ],
      'noctcore-code-quality/interface-prefix-i': 'error',
    },
  },
  // Composition roots keep every Tier C rule above except no-cross-feature-imports.
  {
    files: [`${COMPOSITION_ROOTS_GLOB}/*.{ts,tsx}`],
    rules: {
      'noctcore-architecture/no-cross-feature-imports': 'off',
    },
  },
  // CompactPlayer lazy-loads LyricsPanel when the user opens lyrics in compact
  // mode. Allow only `lyrics` here so the rest of `player` stays isolated.
  {
    files: ['apps/web/src/components/player/CompactPlayer/CompactPlayer.tsx'],
    rules: {
      'noctcore-architecture/no-cross-feature-imports': [
        'error',
        { sharedFeatures: ['shared', 'ui', 'companion', 'lyrics'] },
      ],
    },
  },
  // The flat renderer hook modules are hook buckets too, with the same grab-bag
  // risk as a colocated `<Name>.queries.ts`, and previously outside every Tier C glob.
  {
    files: ['apps/web/src/hooks/**/*.{ts,tsx}'],
    rules: {
      'noctcore-react/max-hooks-per-file': ['error', { fileSuffixes: ['.ts', '.tsx'] }],
    },
  },
  // Hook-bucket backlog: query modules that predate the limit. The count in the
  // comment is what they must come down to 4 from.
  {
    files: [
      'apps/web/src/hooks/queries/usePlaylists.ts', // 12 exported hooks
      'apps/web/src/hooks/queries/useSmartPlaylists.ts', // 7 exported hooks
    ],
    rules: {
      'noctcore-react/max-hooks-per-file': 'off',
    },
  },
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/release/**',
      '**/.astro/**',
      '**/coverage/**',
      '**/generated/**',
      // Expo prebuild output and Metro/Expo CLI caches (gitignored).
      'apps/mobile/android/**',
      'apps/mobile/ios/**',
      'apps/mobile/.expo/**',
      // Rust tier: cargo build output and Tauri's regenerated permission
      // schemas. Nothing in either is authored here.
      '**/target/**',
      'apps/desktop/src-tauri/gen/**',
      '.design-sync/**',
      // Agent worktrees are whole checkouts of this repo nested inside it. They
      // have their own `eslint.config.mjs` and their own (often unbuilt)
      // `node_modules`, so `eslint .` at the root tries to load a plugin from a
      // sibling checkout and dies before it lints anything of ours. Never
      // authored here, and never present in CI.
      '.claude/worktrees/**',
      '**/*.js',
    ],
  }
);
