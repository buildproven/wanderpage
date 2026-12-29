// @design DES-WEB-TERMS
// The hosted terms of use. The static export removes this folder: a user's own trip site is their content, under their terms.
import type { Metadata } from "next";
import Link from "next/link";
import { hostedPageMetadata } from "@/lib/site-meta";

export const metadata: Metadata = hostedPageMetadata({
  path: "/terms",
  title: "Terms — Wanderpage",
  description: "Terms of use for hosted Wanderpage: your photos stay yours, no warranty, limited liability.",
});

export default function TermsPage() {
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "3rem 1.25rem", lineHeight: 1.6, fontFamily: "var(--font-sans)" }}>
      <p>
        <Link href="/">Wanderpage</Link>
      </p>
      <h1 style={{ fontFamily: "var(--font-editorial)" }}>Terms</h1>
      <p>Last updated: December 28, 2026</p>
      <p>
        Wanderpage is run by Vibe Build Lab LLC, trading as BuildProven. By using it you accept these terms. If you don&rsquo;t, please
        don&rsquo;t use it.
      </p>
      <h2>Your photos and stories</h2>
      <p>
        You keep your rights in your photos and words. You give us only the permission we need to store, process and show them for you,
        until you delete them. You are responsible for what you upload and publish: that you have the right to use it, that people in it
        would be fine with it, and that it breaks no law.
      </p>
      <p>
        AI may help choose photos and write text. It can get things wrong, so check a page before you publish or share it. Location hiding
        and metadata removal lower the risk of giving away where you were. They can&rsquo;t hide what a photo itself shows.
      </p>
      <p>Uploads are temporary and hosting can fail. Keep your own originals. We may remove content that breaks these terms or the law.</p>
      <h2>No warranty</h2>
      <p>
        Wanderpage is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind, express or implied, including
        accuracy, merchantability, fitness for a particular purpose and non-infringement. It may contain mistakes, change or stop working.
      </p>
      <h2>Limit of liability</h2>
      <p>
        To the fullest extent the law allows, Vibe Build Lab LLC, trading as BuildProven, its members and contributors are not liable for
        any loss or damage that comes from using Wanderpage, relying on it or being unable to use it, including lost or exposed photos, lost
        profits, lost data, and indirect, incidental, special, consequential and punitive damages. Any liability that remains is limited to
        US$100 in total. None of this limits liability that the law doesn&rsquo;t let us limit, such as for fraud or, in many places, for
        death or injury caused by negligence, and it doesn&rsquo;t take away your rights as a consumer.
      </p>
      <h2>The software</h2>
      <p>
        The code is open source under the <a href="https://github.com/buildproven/wanderpage/blob/main/LICENSE">MIT licence</a>, which
        applies to your copy of it. The hosted site, name and design belong to Vibe Build Lab LLC, trading as BuildProven. If you run your
        own copy, you are responsible for it.
      </p>
      <h2>The rest</h2>
      <p>
        The laws of the State of Wyoming, USA, apply, except where the law where you live gives you protections that can&rsquo;t be waived.
        If one part of these terms can&rsquo;t be enforced, the rest still applies. If they change, the date at the top changes, and using
        Wanderpage after that means you accept the new version. Changes don&rsquo;t apply to anything that happened before that date.
      </p>
      <p>
        Who we are and how to reach us: <a href="https://buildproven.ai/terms">buildproven.ai/terms</a>. How data is handled:{" "}
        <Link href="/privacy">Privacy</Link>.
      </p>
    </main>
  );
}
