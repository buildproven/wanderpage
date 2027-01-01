import { expect, it } from "vitest";
import { e2ePorts } from "../helpers/e2e-ports";

// Linux gives outgoing connections the ports 32768 to 60999 (net.ipv4.ip_local_port_range): a test port in there can be taken at random.
const FIRST_EPHEMERAL = 32768;

// @verifies ARCH-QA
it("serves the browser tests below the ports Linux hands out, in every checkout", () => {
  const highest = Math.max(...Array.from({ length: 5000 }, (_, i) => e2ePorts(`/work/checkout-${i}`, "").static));
  expect(highest).toBeLessThan(FIRST_EPHEMERAL);
});
