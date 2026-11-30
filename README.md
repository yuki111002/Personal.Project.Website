Mt. Igbobolo Private Mountain Sanctuary
A promotional and reservation web application for Mt. Igbobolo Private Mountain Sanctuary, a privately owned mountain land and pool destination. Originally designed as an HTML5/Google Sheets academic project by Nathaniel S. Yu (BSIT-3B), the platform has been migrated to a modern Vite + React, Tailwind CSS v4, Vercel Serverless, Cloud Firestore, and Gemini AI stack.
Features
Modern React + Vite Frontend: Built with React and Vite (`src/App.jsx`, `src/main.jsx`, `src/index.css`) using Tailwind CSS v4 (`@tailwindcss/vite`) and `Cormorant Garamond` / `Plus Jakarta Sans` typography.
AI-Powered Reservation Modal: Includes dynamic package pricing and an AI-analyzed Preferred Date field (`api/parse-date.js`) powered by Gemini (`@google/genai`), supporting natural-language phrases and full sentences in English, Tagalog, and Kinaray-a.
Floating Availability Assistant: An interactive chatbot (`chatbot.js` + `api/chat.js`) that answers visitor questions and assists with availability checks.
Serverless Backend & Firestore Database: Vercel Serverless Functions (`Node.js >= 20`, ES modules) connected to Cloud Firestore via `firebase-admin` for managing reservations (`api/reservations.js`) and visitor reviews (`api/reviews.js`).
Wavy Infinite Photo Gallery: A dedicated gallery showcasing the adventure hike, pool, and sanctuary grounds with alternating-direction continuous scrolling, wavy offsets, and layered shadows.
Minimalist Mountain Back-to-Top Button: A custom inline SVG mountain peak fixed at the bottom-right corner, revealed dynamically via the Intersection Observer API.
Tech Stack
Layer	Technology	Purpose
Frontend Framework	React, Vite	Single-page application architecture and fast builds
Styling	Tailwind CSS v4 (`@tailwindcss/vite`)	Utility-first responsive styling and custom animations
Typography	Google Fonts	Cormorant Garamond and Plus Jakarta Sans
Backend / API	Vercel Serverless Functions (Node.js >= 20, ESM)	API endpoints for reservations, reviews, chat, and date parsing
Database	Firebase Admin SDK (Cloud Firestore)	Persistent storage for bookings and reviews
AI Integration	Google GenAI (`@google/genai`)	Availability assistant and multilingual date parsing
Deployment	Vercel	Automated CI/CD via Git push
Project Structure
```text
.
├── api/
│   ├── _firebase.js        # Firebase Admin (Firestore) initialization
│   ├── chat.js             # Gemini availability assistant endpoint
│   ├── parse-date.js       # Multilingual AI date parser (EN / TL / Kinaray-a)
│   ├── reservations.js     # Reservation submission and management endpoint
│   └── reviews.js          # Sanctuary reviews endpoint
├── src/
│   ├── App.jsx             # Main application component
│   ├── main.jsx            # React entry point
│   ├── index.css           # Tailwind CSS v4 entry and custom styles
│   └── chatbot.js          # Floating availability assistant UI logic
├── package.json
└── vite.config.js
```
Getting Started
Clone the repository
```bash
   git clone https://github.com/<your-username>/<your-repo-name>.git
   cd <your-repo-name>
   ```
Install dependencies
```bash
   npm install
   ```
Configure environment variables
Create a `.env.local` file (or configure Environment Variables in your Vercel project settings) with your Firebase Admin credentials and Gemini API key (`@google/genai`).
Run locally
```bash
   npm run dev
   ```
To test Vercel Serverless Functions locally alongside the frontend, use the Vercel CLI:
```bash
   vercel dev
   ```
Project Evolution
v1 (Academic Foundation): Built with static HTML5, Tailwind CSS, Flowbite, Vanilla JavaScript, and a Google Apps Script + Google Sheets serverless inquiry form.
v2 (Current Production Stack): Migrated to Vite + React, Tailwind CSS v4, Vercel Serverless Functions, Cloud Firestore, and Gemini AI for multilingual natural-language date parsing and an interactive availability assistant.
Author
Nathaniel S. Yu  
BSIT-3Btechnical illustrator to write raw SVG path data. Instead of using generic icons, the AI developed a bespoke minimalist mountain peak that functions as a navigation element. It then wrote the Intersection Observer logic to ensure the button only appears when the user has scrolled a certain depth.
