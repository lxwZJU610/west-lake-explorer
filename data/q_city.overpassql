[out:json][timeout:90];
(
way["building"](30.218,120.128,30.29,120.193);
way["highway"~"^(primary|secondary|tertiary|trunk|pedestrian)$"](30.218,120.128,30.29,120.193);
way["height"]["building"](30.225,120.193,30.27,120.234);
);
out geom;
