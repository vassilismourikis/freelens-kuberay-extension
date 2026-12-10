import { Renderer } from "@freelensapp/extensions";
import { RayPage } from "./page";
import "./ray.css";

export default class RayRenderer extends Renderer.LensExtension {
  clusterPages: Renderer.LensExtension["clusterPages"] = [{ id: "ray", components: { Page: RayPage } }];
  clusterPageMenus: Renderer.LensExtension["clusterPageMenus"] = [
    {
      id: "ray",
      title: "Ray",
      target: { pageId: "ray" },
      components: { Icon: (props) => <Renderer.Component.Icon {...props} material="device_hub" /> },
    },
  ];
}
