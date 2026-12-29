// @design DES-SITE-META
import Link from "next/link";
import { copyrightLine } from "@/lib/site-meta";

const footerLink = { color: "inherit", display: "inline-block", padding: "0.4rem 0.5rem" };

/** The copyright line and legal links under every hosted page. The shareable site export swaps in `assets/static-site-footer.tsx`. */
export default function SiteFooter() {
  return (
    <footer
      style={{
        padding: "1rem 1.25rem",
        textAlign: "center",
        fontFamily: "var(--font-sans)",
        fontSize: "0.8rem",
        background: "#142720",
        color: "#eee9dc",
      }}
    >
      {copyrightLine}{" "}
      <Link href="/terms" style={footerLink}>
        Terms
      </Link>{" "}
      <Link href="/privacy" style={footerLink}>
        Privacy
      </Link>
    </footer>
  );
}
