[out:json][timeout:300];
// Full geometry for causeways, bridges, islands and the Leifeng Pagoda footprint.
(
  way["name"~"苏堤|白堤|孤山路|断桥|锦带桥|西泠桥|跨虹桥|压堤桥|望山桥|锁澜桥|映波桥"](30.20,120.10,30.30,120.20);
  rel(5740510);
  way(229726934);
  way(30086285);
);
out geom;
