import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'akaidrive',
    entrypoint: '../api/src/worker.ts',
    compatibilityDate: '2026-11-27',
    compatibilityFlags: ['nodejs_compat'],
    domains: ['cloudex.eu.cc'],
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: '39ca2c3a-59e4-4d0c-bda1-f304015d8d78', name: 'akaidrive' }),
      NODE_ENV: bindings.text('production'),
      APP_URL: bindings.text('https://cloudex.eu.cc'),
      API_URL: bindings.text('https://cloudex.eu.cc'),
      ALLOW_REGISTRATION: bindings.text('true'),
      EMAIL_VERIFICATION_REQUIRED: bindings.text('false'),
      GOOGLE_DRIVE_SCOPE: bindings.text('https://www.googleapis.com/auth/drive.file'),
      MAX_UPLOAD_SIZE: bindings.text('0'),
      EMAIL_FROM: bindings.text('AkaiDrive <313.abdurrahman@gmail.com>'),
      SESSION_SECRET: bindings.secret(),
      ENCRYPTION_KEY: bindings.secret(),
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      MAIL_WEBHOOK_URL: bindings.secret(),
      MAIL_WEBHOOK_SECRET: bindings.secret(),
    },
    triggers: [
      triggers.scheduled({
        schedule: '*/15 * * * *',
      }),
    ],
    observability: {
      enabled: true,
      logs: { enabled: true, persist: true },
      traces: { enabled: true, persist: true },
    },
  },
});
