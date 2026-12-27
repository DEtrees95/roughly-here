// Look of the globe. Applied when the globe is created.
export const globeParams = {
  backgroundColor: '#111418',

  // sea and land
  oceanColor: '#161b22',
  landColor: '#2f343c',
  coastColor: '#738091',
  coastOpacity: 0.7,
  oceanShade: 0.35,
  rimIntensity: 0.12,

  // city lights (NASA night imagery) and the real day/night line
  lightsColor: '#cfe0ff',
  lightsStrength: 0.8,
  lightsByDay: 0.3,
  dayBoost: 0.2,

  // atmosphere (a thin haze at the edge of the globe; 0 turns it off)
  atmosphereColor: '#8abbff',
  atmosphereIntensity: 0.18,
  atmosphereFalloff: 5,
  atmosphereSize: 1.08,

  // graticule
  graticuleColor: '#ffffff',
  graticuleOpacity: 0.035,

  // motion
  autoRotate: true,
  rotateSpeed: 0.2,
  rotateResumeDelay: 6,
};
