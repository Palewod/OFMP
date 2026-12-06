// OSM classifies frontage roads by their own function, not as *_link or
// automatically as service roads. These are editable OFMP starting values.
// https://wiki.openstreetmap.org/wiki/Frontage_road
export function defaultFrontageType(category) {
  const main = category.replace(/_link$/, '');
  return (
    {
      motorway: 'primary',
      trunk: 'secondary',
      primary: 'secondary',
      secondary: 'tertiary',
      tertiary: 'service',
      unclassified: 'unclassified',
      street: 'street',
      living_street: 'living_street',
      service: 'service',
      pedestrian: 'footway',
      cycleway: 'cycleway',
      footway: 'footway',
    }[main] || 'unclassified'
  );
}
