import { createProject } from '../editor/model/model.js';
import { planetParameters, planetExtent, planetCRS } from './coordinates.js';
import { planetAtlas } from './atlas.js';
import { defaultPlanetName } from '../editor/ui/i18n.js';
export function createPlanet(values = {}) {
  const project = createProject();
  const planet = planetParameters(values);
  project.name = values.name?.trim() || defaultPlanetName();
  if (values.background) project.extensions.styleTheme.background = values.background;
  project.extensions.planet = {
    ...planet,
    version: 1,
    view: 'globe',
    longitude: 0,
    latitude: 20,
    zoom: 1,
    graticule: true,
    oceanWorld: !!values.oceanWorld,
  };
  project.coordinateSystem = planetCRS(planet);
  planetAtlas(project);
  project.extent = planetExtent(planet);
  // A planet changes the coordinate system, not its cartographic rules. Keep
  // the complete preset (including zoom ranges) instead of replacing it with
  // the three ocean defaults at each new/imported workspace.
  const display = project.extensions.display;
  Object.assign(display, structuredClone(values.display || {}), {
    minZoom: { ...display.minZoom, sea: 0, island: 0, water: 0, ...values.display?.minZoom },
  });
  return project;
}
