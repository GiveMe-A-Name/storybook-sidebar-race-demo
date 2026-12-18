import type { StorybookConfig } from 'storybook-react-rsbuild';

export default {
  framework: {
    name: 'storybook-react-rsbuild',
    options:
      process.env.DEMO_COMPILATION === 'eager'
        ? { builder: { lazyCompilation: false } }
        : {},
  },
  stories: ['../src/*.stories.js'],
} satisfies StorybookConfig;
