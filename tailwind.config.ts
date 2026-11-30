import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{js,ts,jsx,tsx}", "./components/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "#f4f1ea",
        ink: "#222524",
        ember: "#ae441f",
        acid: "#f1d6c7",
        mint: "#d8ddd4",
        peach: "#ecd9c1",
      },
      boxShadow: {
        plate: "0 14px 35px rgba(54, 50, 39, .10)",
      },
    },
  },
  plugins: [],
} satisfies Config;
