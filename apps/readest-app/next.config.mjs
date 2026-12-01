import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SHELL = process.env.SHELL || 'cmd.exe';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isDev = process.env['NODE_ENV'] === 'development';
const appPlatform = process.env['NEXT_PUBLIC_APP_PLATFORM'];

// טעינה בטוחה של Serwist למניעת שגיאות מודול ב-Windows
let withSerwistInit = (config) => config;
try {
  const serwistModule = await import('@serwist/next');
  withSerwistInit = serwistModule.default;
} catch { }

// טעינה בטוחה של BundleAnalyzer
let withBundleAnalyzer = () => (config) => config;
try {
  const analyzerModule = await import('@next/bundle-analyzer');
  withBundleAnalyzer = analyzerModule.default;
} catch { }

const exportOutput = appPlatform !== 'web' && !isDev;
const standaloneOutput = !exportOutput && process.env['BUILD_STANDALONE'] === 'true';

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: exportOutput ? 'export' : standaloneOutput ? 'standalone' : undefined,
  productionBrowserSourceMaps: exportOutput,
  outputFileTracingRoot: standaloneOutput ? path.join(__dirname, '../../') : undefined,
  pageExtensions: exportOutput ? ['jsx', 'tsx'] : ['js', 'jsx', 'ts', 'tsx'],
  images: {
    unoptimized: true,
  },
  devIndicators: false,
  experimental: {
    turbopackFileSystemCacheForDev: true,
    turbopackFileSystemCacheForBuild: false,
    proxyClientMaxBodySize: standaloneOutput ? 1024 * 1024 * 1024 : 32 * 1024 * 1024,
  },
  assetPrefix: '',
  reactStrictMode: true,
  serverExternalPackages: ['isows'],
  allowedDevOrigins: ['192.168.2.120'],
  webpack: (config, { isServer }) => {
    const packagesRoot = path.resolve(__dirname, '../../packages');

    config.resolve.modules = [
      ...(config.resolve.modules || []),
      packagesRoot,
      path.resolve(__dirname, 'node_modules'),
    ];

    config.resolve.alias = {
      ...config.resolve.alias,
      nunjucks: 'nunjucks/browser/nunjucks.js',
      fflate: path.resolve(__dirname, 'node_modules/fflate'),
      'js-mdict': path.resolve(packagesRoot, 'js-mdict/src/index.ts'),
      'foliate-js/': path.resolve(packagesRoot, 'foliate-js') + '/',
      'foliate-js': path.resolve(packagesRoot, 'foliate-js'),
    };

    return config;
  },
  turbopack: {
    resolveAlias: {
      nunjucks: 'nunjucks/browser/nunjucks.js',
      fflate: './node_modules/fflate',
    },
  },
  transpilePackages: [
    'ai',
    'ai-sdk-ollama',
    '@ai-sdk/react',
    '@assistant-ui/react',
    '@assistant-ui/react-ai-sdk',
    '@assistant-ui/react-markdown',
    'streamdown',
    'foliate-js',
    'js-mdict',
    'franc-min',
    ...(isDev
      ? []
      : [
        'i18next-browser-languagedetector',
        'react-i18next',
        'i18next',
        '@tauri-apps',
        'highlight.js',
        'marked',
      ]),
  ],
  async rewrites() {
    return [
      {
        source: '/reader/:ids',
        destination: '/reader?ids=:ids',
      },
      {
        source: '/o/book/:hash/annotation/:id',
        destination: '/o?book=:hash&note=:id',
      },
      {
        source: '/s/:token',
        destination: '/s?token=:token',
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/.well-known/apple-app-site-association',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
        ],
      },
      {
        source: '/_next/static/:path*',
        headers: [
          {
            key: 'Cross-Origin-Embedder-Policy',
            value: 'require-corp',
          },
          {
            key: 'Cache-Control',
            value: isDev
              ? 'public, max-age=0, must-revalidate'
              : 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
};

const pwaDisabled = isDev || appPlatform !== 'web';

const withPWA = pwaDisabled
  ? (config) => config
  : withSerwistInit({
    swSrc: 'src/sw.ts',
    swDest: 'public/sw.js',
    cacheOnNavigation: true,
    reloadOnOnline: true,
    disable: false,
    register: true,
    scope: '/',
  });

const withAnalyzer = withBundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
});

export default withPWA(withAnalyzer(nextConfig));