[out:json][timeout:180];
// West Lake (西湖) water body. Using id-based lookup after name search failed to be reliable.
// Bounding box covers the lake plus a margin for shoreline geometry.
(
  way["natural"="water"]["name"~"西湖"](30.20,120.10,30.30,120.20);
);
out geom;
