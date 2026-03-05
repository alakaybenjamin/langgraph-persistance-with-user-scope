/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
      },
      colors: {
        surface: {
          DEFAULT: "#0f0f11",
          1: "#18181b",
          2: "#1f1f23",
          3: "#27272b",
          4: "#303036",
        },
        brand: {
          DEFAULT: "#7c6af7",
          hover: "#6a57e8",
          muted: "rgba(124,106,247,0.15)",
        },
      },
      keyframes: {
        fadeIn: { from: { opacity: "0", transform: "translateY(4px)" }, to: { opacity: "1", transform: "translateY(0)" } },
        pulse: { "0%,100%": { opacity: "1" }, "50%": { opacity: ".4" } },
      },
      animation: {
        fadeIn: "fadeIn 0.2s ease-out",
        pulse: "pulse 1.4s cubic-bezier(0.4,0,0.6,1) infinite",
      },
    },
  },
  plugins: [],
};
