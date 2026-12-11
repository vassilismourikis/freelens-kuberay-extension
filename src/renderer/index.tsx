import { Renderer } from "@freelensapp/extensions";
import { rayViews } from "./navigation";
import type { RayView } from "./navigation";
import { RayPage } from "./page";
import "./ray.css";

const views = Object.keys(rayViews) as RayView[];

export default class RayRenderer extends Renderer.LensExtension {
  clusterPages: Renderer.LensExtension["clusterPages"] = views.map((view) => ({
    id: rayViews[view].pageId,
    components: { Page: () => <RayPage view={view} /> },
  }));
  clusterPageMenus: Renderer.LensExtension["clusterPageMenus"] = [
    {
      id: "ray",
      title: "Ray",
      components: { Icon: (props) => <Renderer.Component.Icon {...props} material="device_hub" /> },
    },
    ...views.map((view) => ({
      id: "ray-menu-" + view,
      parentId: "ray",
      title: rayViews[view].title,
      target: { pageId: rayViews[view].pageId },
      components: {},
    })),
  ];
}
