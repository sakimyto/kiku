import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { kikuVitePlugin } from "@sakimyto/kiku/vite";

export default defineConfig({
  plugins: [kikuVitePlugin({ backend: "kiku-native", srcDir: "src" }), react()],
});
