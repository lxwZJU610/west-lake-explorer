[out:json][timeout:300];
// Island polygons + surrounding hills/summits for skyline and terrain shaping.
(
  way["place"="island"](30.20,120.10,30.30,120.20);
  rel["place"="island"](30.20,120.10,30.30,120.20);
  way["natural"="water"]["name"~"西湖"](30.20,120.10,30.30,120.20);
  rel["natural"="water"]["name"="西湖"](30.20,120.10,30.30,120.20);
  // hills around the lake
  node["natural"="peak"](30.18,120.08,30.32,120.22);
  node["natural"="hill"](30.18,120.08,30.32,120.22);
);
out geom tags;
