// Renders a component in jsdom and finds controls the way a person does: by the words on them.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

export type Screen = Awaited<ReturnType<typeof renderScreen>>;

export async function renderScreen(node: ReactNode) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));

  const button = (label: string, within: ParentNode = host) => {
    const found = [...within.querySelectorAll("button")].find(item => item.textContent?.includes(label));
    if (!found) throw new Error(`No button "${label}" in: ${host.textContent}`);
    return found;
  };
  /** An input or textarea by its aria-label, else by the text of the label around it. */
  const field = (label: string) => {
    const named = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
    if (named) return named;
    const wrapper = [...host.querySelectorAll("label")].find(item => item.textContent?.trim().startsWith(label));
    const control = wrapper?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    if (!control) throw new Error(`No field "${label}" in: ${host.textContent}`);
    return control;
  };

  return {
    host,
    button,
    field,
    text: () => host.textContent ?? "",
    alert: () => host.querySelector('[role="alert"]')?.textContent,
    click: (element: HTMLElement) => act(async () => element.click()),
    type: (label: string, value: string) =>
      act(async () => {
        const control = field(label),
          prototype = control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value);
        control.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    submit: () =>
      act(async () => {
        host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }),
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

/** A promise the test settles by hand, to look at the screen while a request is still open. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => (resolve = done));
  return { promise, resolve };
}
