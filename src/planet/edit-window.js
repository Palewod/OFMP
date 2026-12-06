import {
  planetParameters,
  geographicCoordinate,
  MAX_LATITUDE,
  projectCoordinate, planetExtent,
} from "./coordinates.js";
import { selectionBox } from "./transfer.js";

// The selected geographic rectangle is independent of the overview camera.
// Every editable/exported planar workspace uses one ordinary Mercator frame.
export function mercatorSelection(planet, selection) {
  const projection = {
    ...planetParameters({ ...planet, editorProjection: "mercator" }),
    view: "mercator",
  };
  let corners = selection.selectionCorners;
  if (!corners) {
    const bounds = selection.geographicBounds || selection;
    if (
      [bounds.west, bounds.east, bounds.north, bounds.south].every(
        Number.isFinite,
      )
    )
      corners = [
        { longitude: bounds.west, latitude: bounds.north },
        { longitude: bounds.east, latitude: bounds.south },
      ];
    else
      corners = [
        geographicCoordinate({ x: selection.x, y: selection.y }, planet),
        geographicCoordinate(
          { x: selection.x + selection.w, y: selection.y + selection.h },
          planet,
        ),
      ];
  }
  if (
    corners.some(
      (q) =>
        !Number.isFinite(q.longitude) ||
        !Number.isFinite(q.latitude) ||
        Math.abs(q.latitude) > MAX_LATITUDE + 1e-9,
    )
  )
    throw Error(
      "所选区域超出墨卡托投影的有效纬度（±85.051129°），无法生成平面地图",
    );
  const box = selectionBox(corners[0], corners[1], projection);
  if (!(box.w > 1e-6 && box.h > 1e-6)) throw Error("请选择有面积的截取区域");
  return { projection, box };
}

export function mercatorExportRegion(planet, bounds = null) {
  const projection = { ...planetParameters(planet), editorProjection: 'mercator', centralMeridian: 0 };
  const extent = planetExtent(projection);
  if (!bounds) return { projection, box: { x: 0, y: 0, w: extent.width, h: extent.height } };
  const { west, east, north, south } = bounds;
  if (![west, east, north, south].every(Number.isFinite) || Math.abs(west) > 180 || Math.abs(east) > 180 ||
      north > MAX_LATITUDE || south < -MAX_LATITUDE || north <= south || east === west || west - east === 360)
    throw Error('请输入有效的经纬度范围');
  const a = projectCoordinate(west, north, projection);
  const b = projectCoordinate(east < west ? east + 360 : east, south, projection);
  return { projection, box: { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y } };
}
