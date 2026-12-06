// Both settings panels, every projection and exports use styleTheme. A planet
// window must carry it too; it is not an independent project preference.
export function canvasColor(project) {
  return project.extensions?.styleTheme?.background ||
    (project.extensions?.planet?.oceanWorld ? project.extensions?.styleTheme?.water || '#aad3df' : '#f2f0e7');
}
