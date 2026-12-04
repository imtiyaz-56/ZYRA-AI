
# ZYRA AI

An AI-powered conversational assistant built with React, Vite, Google Gemini, and Supabase.

## Live Application

**[Visit ZYRA AI](https://asim-zyra-ai.netlify.app/)**

## Features

- AI-powered conversations using Google Gemini
- User authentication with Supabase
- Persistent chat history
- Real-time streaming responses
- Markdown-formatted responses
- Mathematical equation rendering with KaTeX
- Mermaid diagram rendering
- Document uploads and text extraction
- Copy assistant responses with formatting
- Responsive chat interface

## Technologies Used

- React
- Vite
- JavaScript
- Google Gemini API
- Supabase Authentication and Database
- Netlify Functions
- React Markdown
- KaTeX
- Mermaid

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/imtiyaz-56/ZYRA-AI.git
```

### 2. Navigate to the project directory

```bash
cd ZYRA-AI
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure Environment Variables

Create a `.env` file in the project root directory and add your credentials:

```env
GEMINI_API_KEY=your_gemini_api_key
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
GEMINI_MODEL=your_gemini_model
```

Replace the example values with your actual credentials. Never upload private API keys or secrets to GitHub.

### 5. Start the Development Server

```bash
npx netlify dev
```

## Production Build

To create a production build, run:

```bash
npm run build
```

## Deployment

ZYRA AI is deployed using Netlify and connected to its GitHub repository.

**Live Website:** https://asim-zyra-ai.netlify.app/

## Security

- Private API keys and credentials must never be committed to GitHub.
- Keep `.env` excluded through `.gitignore`.
- Configure production environment variables securely in Netlify.
- Never expose Supabase service-role keys in frontend code.

## License

No license has been specified yet.
