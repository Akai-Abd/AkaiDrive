import React from 'react';
import { ArrowLeft, Cloud, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';

export function PrivacyPage() {
  return (
    <div className="relative min-h-screen bg-slate-100 dark:bg-[#050816] text-slate-900 dark:text-slate-100 p-4 md:p-8">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-24 -left-24 w-[420px] h-[420px] rounded-full bg-indigo-500/20 blur-[120px]" />
        <div className="absolute bottom-0 right-0 w-[400px] h-[400px] rounded-full bg-cyan-500/15 blur-[120px]" />
      </div>

      <main className="relative z-10 max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/login"
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400"
          >
            <ArrowLeft className="w-4 h-4" /> Back to AkaiDrive
          </Link>
          <div className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            Last updated: December 4, 2026
          </div>
        </div>

        <article className="rounded-3xl glass-panel p-6 md:p-10 space-y-7">
          <header className="flex items-center gap-3 pb-4 border-b border-slate-200/70 dark:border-slate-800">
            <div className="p-2.5 rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-500 text-white shadow-lg shadow-indigo-500/25">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight">AkaiDrive Privacy Policy</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                How AkaiDrive handles your account information and Google Drive data
              </p>
            </div>
          </header>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">1. Overview</h2>
            <p>
              AkaiDrive is a unified cloud storage manager that lets you connect your own Google
              Drive accounts, organize folders, stream file uploads and downloads, and share files
              with fine-grained permissions.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              2. Information We Collect
            </h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong>Account &amp; Profile Data:</strong> Name, email address, and (when using
                Google Sign-In via <code className="font-mono text-xs">openid</code>,{' '}
                <code className="font-mono text-xs">email</code>, and{' '}
                <code className="font-mono text-xs">profile</code>) your Google account identifier
                and verified email status.
              </li>
              <li>
                <strong>Google Drive Data (Limited Scope):</strong> When you connect a Google Drive
                account, AkaiDrive requests only the{' '}
                <code className="font-mono text-xs break-all">
                  https://www.googleapis.com/auth/drive.file
                </code>{' '}
                scope. This grants access solely to files and folders created or opened through
                AkaiDrive—not unrelated files in your Google Drive.
              </li>
              <li>
                <strong>File Metadata &amp; Quota Information:</strong> File names, sizes, MIME
                types, folder hierarchy, storage account quota stats, share links, and activity logs
                needed to render your workspace and enforce access permissions.
              </li>
              <li>
                <strong>Authentication Cookies:</strong> Strictly necessary HTTP-only session and
                OAuth state cookies used to keep you signed in and protect against CSRF attacks.
              </li>
            </ul>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              3. How We Use &amp; Store Data
            </h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong>Zero-Disk Streaming:</strong> Uploaded and downloaded file contents stream
                directly through memory between your browser and Google Drive without being saved
                to AkaiDrive server disk.
              </li>
              <li>
                <strong>Encrypted Credentials:</strong> Google OAuth access and refresh tokens are
                encrypted at rest using AES-256-GCM and used only to execute file operations you
                initiate or sync your connected folder.
              </li>
              <li>
                <strong>No Sale or Advertising Use:</strong> AkaiDrive never sells, rents, or
                shares your personal data or Google Drive data with third parties, data brokers, or
                advertising networks, and never uses Google user data to train generalized AI/ML
                models.
              </li>
            </ul>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              4. Google API Services User Data Policy (Limited Use)
            </h2>
            <p>
              AkaiDrive&apos;s use and transfer to any other app of information received from Google
              APIs will adhere to the{' '}
              <a
                href="https://developers.google.com/terms/api-services-user-data-policy"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-indigo-600 dark:text-indigo-400 underline"
              >
                Google API Services User Data Policy
              </a>
              , including the Limited Use requirements.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              5. Retention, Revocation &amp; Deletion
            </h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong>Disconnect or Revoke Access:</strong> You can disconnect any linked Google
                Drive account inside AkaiDrive under <strong>Storage Accounts</strong> at any time,
                or revoke AkaiDrive&apos;s permissions directly in your{' '}
                <a
                  href="https://myaccount.google.com/permissions"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-indigo-600 dark:text-indigo-400 underline"
                >
                  Google Account Permissions
                </a>
                .
              </li>
              <li>
                <strong>Data Deletion:</strong> Permanently deleting files removes both the Drive
                object and its metadata record. To request full account deletion, contact your
                AkaiDrive instance administrator via the support email listed on the Google OAuth
                consent screen.
              </li>
            </ul>
          </section>
        </article>
      </main>
    </div>
  );
}
