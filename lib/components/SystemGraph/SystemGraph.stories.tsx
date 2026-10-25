import type { Meta, StoryObj } from "@storybook/react";
import SystemGraph from "./SystemGraph";
import { clusterGraphFixture } from "./fixtures/clusterGraph";
import { clusterIconsFixture } from "./fixtures/clusterIcons";

/**
 * SystemGraph renders a layered cluster-topology diagram:
 * Repos (left) -> Apps clustered by group (middle) -> Databases (right),
 * with Cloud/VM cards, GitOps chips, ingress host lists, collapse/expand,
 * dependency absorption into chips, right-click context menus, pin/drag,
 * fuzzy search, saved views, a node-details rail, a docs tab and SVG/PNG export.
 *
 * The fixture is a real snapshot of the talos-homelab cluster (138 nodes,
 * 156 edges) copied from the source engine's demo data.
 */
const meta: Meta<typeof SystemGraph> = {
  title: "Components/SystemGraph",
  component: SystemGraph,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Layered Repo -> App -> Database topology graph. Ported from the standalone system-graph D3 engine (TALOS-gsgh.17).",
      },
    },
  },
};
export default meta;

type Story = StoryObj<typeof SystemGraph>;

/** Full topology with brand logos (icons served from /system-graph/). */
export const ClusterTopology: Story = {
  args: {
    data: clusterGraphFixture,
    icons: clusterIconsFixture,
    iconBasePath: "/system-graph/",
    style: { height: "100vh", width: "100%" },
  },
};

/** No icon map supplied — nodes fall back to a mono-letter glyph box. */
export const WithoutIcons: Story = {
  args: {
    data: clusterGraphFixture,
    style: { height: "100vh", width: "100%" },
  },
};

/** Color override via the optional domain config. */
export const RecoloredKinds: Story = {
  args: {
    data: clusterGraphFixture,
    icons: clusterIconsFixture,
    iconBasePath: "/system-graph/",
    config: {
      kindColors: { App: "#4ade80", Database: "#f472b6", Repo: "#f59e0b" },
    },
    style: { height: "100vh", width: "100%" },
  },
};
