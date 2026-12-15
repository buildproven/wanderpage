// @design DES-SITE-META
import { copyrightLine } from "@/lib/site-meta";

/** The copyright line under every hosted page. The shareable site export swaps in `assets/static-site-footer.tsx`. */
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
      {copyrightLine}
    </footer>
  );
}
