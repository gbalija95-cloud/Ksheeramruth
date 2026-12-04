// Settings for the Ksheeramruth frontend.
window.KS_CONFIG = {
  // Where the API runs. Local: http://localhost:8000   Live: your Render URL.
  API: "https://ksheeramruth-3.onrender.com",

  // Where the maps open before a customer drops a pin. Set this to the middle of your delivery area.
  // [latitude, longitude] and a zoom level (5 = whole country, 13 = a town, 16 = a street).
  MAP_CENTER: [20.5937, 78.9629],
  MAP_ZOOM: 5,

  // Draws the delivery route along real roads. The public demo server is for light use;
  // set to "" to draw straight lines instead.
  OSRM: "https://router.project-osrm.org",
};
