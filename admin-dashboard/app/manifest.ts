import type { MetadataRoute } from "next";

// 存到 iPhone 主畫面時用：名稱、圖示、打開後直接進「今日」、不顯示瀏覽器外框。
// 不做離線：後台的數字過期了比打不開更糟。
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "VibeSync 後台",
    short_name: "VS 後台",
    start_url: "/today",
    scope: "/",
    display: "standalone",
    background_color: "#fafafa",
    theme_color: "#fafafa",
    lang: "zh-TW",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
