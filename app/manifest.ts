import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Sembrel",
    short_name: "Sembrel",
    description: "Product knowledge for software teams and the coding agents that work with them.",
    start_url: "/",
    display: "standalone",
    background_color: "#101011",
    theme_color: "#101011",
    icons: [
      { src: "/brand/sembrel-app-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/sembrel-app-icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/sembrel-app-icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
