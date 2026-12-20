import tseslint from 'typescript-eslint';
import obsidianmd from 'eslint-plugin-obsidianmd';
import { globalIgnores } from 'eslint/config';

export default tseslint.config(
  globalIgnores(['node_modules', 'dist', 'main.js', 'esbuild.mjs', 'package.mjs', 'version-bump.mjs', 'eslint.config.mjs']),
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  ...obsidianmd.configs.recommended,
);
