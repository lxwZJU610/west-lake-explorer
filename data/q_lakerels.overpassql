[out:json][timeout:180];
// Find the West Lake multipolygon relation by tag combination and bbox,
// then print only tags+center (small payload) to identify the correct id.
rel["natural"="water"](30.20,120.10,30.30,120.20);
out tags center;
