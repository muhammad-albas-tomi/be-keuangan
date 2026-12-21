// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      "prettier/prettier": ["error", { endOfLine: "auto" }],
    },
  },
  {
    // Kode bawaan LazyNest (`lzn init`) memakai `any`; aturan ketat tetap berlaku untuk modul aplikasi.
    files: ['src/common/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-enum-comparison': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    // Engine batas harian (D-07): fungsi murni tanpa dependensi dan tanpa jam
    // sistem/acak, supaya hasil server dan klien identik. Spec boleh import.
    files: ['src/shared/budget-engine/budget-engine.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'require', message: 'Engine tidak boleh punya dependensi.' },
        { name: 'performance', message: 'Engine tidak boleh membaca jam.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportDeclaration, ImportExpression',
          message: 'Engine tidak boleh punya dependensi.',
        },
        {
          selector: "MemberExpression[object.name='Date'][property.name='now']",
          message: 'Engine tidak boleh membaca jam; terima tanggal lewat input.',
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Engine tidak boleh membaca jam; terima tanggal lewat input.',
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: 'Engine tidak boleh membaca jam; terima tanggal lewat input.',
        },
        {
          selector:
            "MemberExpression[object.name='Math'][property.name='random']",
          message: 'Engine harus deterministik.',
        },
      ],
    },
  },
);
