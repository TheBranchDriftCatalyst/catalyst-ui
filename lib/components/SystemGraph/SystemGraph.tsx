"use client";
// SystemGraph — React wrapper around the ported system-graph D3 engine.
//
// Mounts the imperative engine into a container ref: it builds the template
// chrome into the root, constructs the engine from props, and tears both down
// on unmount (or when a structural prop changes). The engine reads its inputs
// once at construction, so changing `data`/`icons`/`config` recreates it.
//
// NOTE: pass stable (memoized) `data`/`icons`/`config` objects — a new object
// identity on every parent render will rebuild the graph and reset transient
// view state (pan/zoom, collapsed groups, hidden nodes).

import React, { useEffect, useRef } from "react";
import { buildTemplate } from "./template";
import { createSystemGraphEngine } from "./engine";
import type { SystemGraphProps } from "./types";
import "./SystemGraph.css";

export const SystemGraph: React.FC<SystemGraphProps> = ({
  data,
  icons,
  iconBasePath,
  config,
  storageKey,
  schema,
  schemaUrl,
  className,
  style,
}) => {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    buildTemplate(root);
    const engine = createSystemGraphEngine(root, {
      data,
      icons,
      iconBasePath,
      config,
      storageKey,
      schema,
      schemaUrl,
    });
    return () => engine.destroy();
  }, [data, icons, iconBasePath, config, storageKey, schema, schemaUrl]);

  return (
    <div ref={rootRef} className={className ? `sg-root ${className}` : "sg-root"} style={style} />
  );
};

export default SystemGraph;
