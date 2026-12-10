let nextInstance = 0;

const idReferences = ["for", "aria-labelledby", "aria-describedby", "aria-controls", "aria-owns"];

/** Translate the classic shell's element names into unique DOM IDs for an embedded mount. */
export function scopeSystemGraphShell(mount?: HTMLElement) {
  const scope = mount ?? document;
  const prefix = mount ? `system-graph-${++nextInstance}-` : "";
  const id = (name: string) => prefix + name;
  const selector = (value: string) =>
    prefix ? value.replace(/#([\w-]+)/g, (_, name: string) => "#" + id(name)) : value;
  const restorers: Array<() => void> = [];

  if (mount) {
    const names = new Set<string>();
    for (const element of mount.querySelectorAll("[id]")) {
      const original = element.id;
      names.add(original);
      const previousName = element.getAttribute("data-system-graph-id");
      element.id = id(original);
      element.setAttribute("data-system-graph-id", original);
      restorers.push(() => {
        element.id = original;
        if (previousName === null) element.removeAttribute("data-system-graph-id");
        else element.setAttribute("data-system-graph-id", previousName);
      });
    }
    for (const attribute of idReferences) {
      for (const element of mount.querySelectorAll(`[${attribute}]`)) {
        const original = element.getAttribute(attribute)!;
        const next = original
          .split(/\s+/)
          .map(name => (names.has(name) ? id(name) : name))
          .join(" ");
        if (next === original) continue;
        element.setAttribute(attribute, next);
        restorers.push(() => element.setAttribute(attribute, original));
      }
    }
  }

  return {
    id,
    selector,
    mode: mount ?? document.body,
    events: mount ?? window,
    byId: (name: string) => scope.querySelector<HTMLElement>("#" + id(name)),
    query: (value: string) => scope.querySelector(selector(value)),
    queryAll: (value: string) => scope.querySelectorAll(selector(value)),
    restore: () => restorers.forEach(restore => restore()),
  };
}
