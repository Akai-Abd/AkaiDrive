import React from 'react';
import { ArrowLeft, Cloud, Scale } from 'lucide-react';
import { Link } from 'react-router-dom';

export function TermsPage() {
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
            <Scale className="w-4 h-4 text-indigo-500" />
            Last updated: December 4, 2026
          </div>
        </div>

        <article className="rounded-3xl glass-panel p-6 md:p-10 space-y-7">
          <header className="flex items-center gap-3 pb-4 border-b border-slate-200/70 dark:border-slate-800">
            <div className="p-2.5 rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-500 text-white shadow-lg shadow-indigo-500/25">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight">AkaiDrive Terms of Service</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Terms governing access to and use of this AkaiDrive cloud workspace
              </p>
            </div>
          </header>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              1. Acceptance of Terms
            </h2>
            <p>
              By creating an account, signing in, or linking a Google Drive storage account to
              AkaiDrive, you agree to these Terms of Service and our{' '}
              <Link to="/privacy" className="font-medium text-indigo-600 dark:text-indigo-400 underline">
                Privacy Policy
              </Link>
              .
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              2. Account &amp; Google Drive Authorization
            </h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                You are responsible for safeguarding your login credentials, API keys, and any
                public share links or permissions you create.
              </li>
              <li>
                You must only connect Google Drive accounts that you own or are authorized to manage,
                and you may revoke access at any time from <strong>Storage Accounts</strong> or your
                Google Account settings.
              </li>
            </ul>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              3. Acceptable Use &amp; Your Content
            </h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                You retain full ownership and responsibility for all files uploaded, stored, shared,
                or transferred through your connected Google Drive storage.
              </li>
              <li>
                You agree not to use AkaiDrive to distribute malware, infringe intellectual property,
                or violate applicable laws or Google&apos;s Terms of Service.
              </li>
            </ul>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              4. Service Availability &amp; Disclaimer
            </h2>
            <p>
              AkaiDrive streams operations between your browser and third-party cloud providers such
              as Google Drive on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis without
              warranties of any kind. Underlying file storage remains subject to your connected
              provider&apos;s quotas, uptime, and policies.
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}
