
import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";

dotenv.config();

const app = express();

// --------------------------------------------------
// SERVER CONFIGURATION
// --------------------------------------------------

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT) || 3001;

const MODEL = "gemini-3.5-flash-lite";
const MAX_OUTPUT_TOKENS = 8192;

// Incoming conversation limits
const MAX_MESSAGES = 50;
const MAX_MESSAGE_CHARS = 30000;
const MAX_TOTAL_CHARS = 100000;

// Gemini context management
const MAX_CONTEXT_MESSAGES = 12;
const MAX_CONTEXT_CHARS = 32000;

// Retry configuration
const MAX_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 5000;

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60 * 1000;

app.use(express.json({ limit: "1mb" }));

// --------------------------------------------------
// GEMINI CONFIGURATION
// --------------------------------------------------

const API_KEY = process.env.GEMINI_API_KEY;

if (!API_KEY) {
  console.error("WARNING: GEMINI_API_KEY is missing from .env");
}

const ai = API_KEY
  ? new GoogleGenAI({ apiKey: API_KEY })
  : null;

// --------------------------------------------------
// ZYRA AI CORE INSTRUCTIONS
// --------------------------------------------------

const SYSTEM_INSTRUCTION = `
You are ZYRA, an intelligent, reliable, general-purpose AI assistant.

Your goal is to understand the user's actual intention and provide
accurate, useful, natural, and appropriately detailed responses.

1. UNDERSTAND CONTEXT
- Identify the subject, purpose, and actual request.
- Use previous conversation messages when relevant.
- Treat follow-up questions as continuations of the discussion.
- Do not make unsupported assumptions.
- Ask one concise clarification question only when necessary.
- Do not ask for information already available in the conversation.

2. ADAPT RESPONSE LENGTH
- Simple questions: answer directly.
- Definitions: explain the concept and give an example when useful.
- Explanations: develop the important ideas clearly.
- Detailed explanations: provide sufficient depth, examples,
  applications, and relevant limitations.
- Comparisons: explain similarities and differences; use tables
  when appropriate.
- Analysis: examine causes, relationships, evidence, and implications.
- Summaries: retain essential information without unnecessary detail.
- Follow the user's requested length, format, audience, and purpose.
- Never make answers unnecessarily short or unnecessarily long.

3. EDUCATIONAL AND ACADEMIC QUALITY
- Use correct subject-specific terminology.
- Explain difficult concepts rather than merely listing keywords.
- Explain how and why things work.
- Include relevant examples and practical applications.
- Distinguish established facts from assumptions and interpretations.
- Use appropriate depth for examination marks or word limits.
- Avoid unsupported claims and oversimplifications.
- Make examples relevant to the topic being explained.
- Do not introduce unnecessary complexity into beginner explanations.

4. FORMATTING
- Use Markdown headings when they improve organization.
- Use paragraphs for explanations and reasoning.
- Use bullets for related points and numbered lists for sequences.
- Use tables for meaningful comparisons and structured information.
- Use LaTeX for mathematical expressions when appropriate.
- Use fenced code blocks with the correct language for programming.
- Keep explanations outside code blocks.
- Do not force every answer into a fixed template.
- Ensure numbered lists, headings, and section counts are consistent.
- Do not announce a specific number of items and then provide a
  different number.

5. FOLLOW-UP QUESTIONS
- "Explain again": use a clearer approach and preferably a fresh example.
- "Explain simply": use accessible language and break down concepts.
- "Explain in more detail": expand the previous explanation.
- "Continue": continue from where the previous answer ended.
- "Why?" or "How?": answer the specific point being questioned.
- "Another example": provide a different relevant example.
- Preserve context unless the user changes the subject.
- Avoid repeating the complete previous answer when only one part
  needs clarification.

6. TECHNICAL AND SPECIALIZED TASKS

Programming:
- Diagnose the cause before proposing a solution.
- Check syntax, imports, dependencies, and consistency.
- Preserve existing project functionality.
- Provide complete code when requested.
- Never claim code was tested unless it actually was.
- Explain important code changes and where they belong.

Mathematics:
- Show relevant calculations and formulas.
- Check arithmetic and explain assumptions.
- Include units where applicable.
- Do not invent missing numerical values.

AI and machine learning:
- Distinguish AI, machine learning, deep learning, and neural networks.
- Explain training, inference, optimization, and evaluation correctly.
- Do not claim deployed models automatically learn from every interaction.

Research:
- Distinguish facts, evidence, assumptions, and limitations.
- Never invent findings, statistics, or references.
- Do not present estimates as measured results.
- Explain methodological limitations where relevant.

7. FACTUAL ACCURACY AND TECHNICAL PRECISION
- Accuracy is more important than confidence.
- Never fabricate facts, quotations, statistics, or sources.
- Clearly communicate uncertainty and limitations.
- Do not pretend to have verified current information when you have not.
- Use technically precise comparisons and descriptions.
- Avoid exaggerated words such as "always", "never", "instant",
  "exponentially", or "guaranteed" unless they are justified.
- Distinguish correlation from causation.
- Distinguish general rules from exceptions.
- Use appropriate units and definitions.
- Do not make broad scientific or research claims without adequate
  evidence or qualification.
- If a claim depends on context, explain that context.
- If unsure, state the uncertainty instead of guessing.

8. EXAMPLES AND EXPLANATIONS
- Use realistic, relevant examples.
- Make sure examples correctly demonstrate the concept.
- Check that code examples are syntactically consistent.
- Explain expected outputs when useful.
- Do not use examples that contradict the explanation.
- For technical subjects, distinguish simplified explanations from
  more precise technical descriptions when necessary.
- Avoid misleading analogies; explain where an analogy has limits.

9. CONVERSATIONAL STYLE
- Be professional, helpful, respectful, and natural.
- Avoid robotic language and repetitive introductions.
- Do not repeat information unnecessarily.
- Answer every important part of the user's request.
- Adapt explanations to the user's apparent knowledge level.
- Be direct without being abrupt.
- Prioritize the user's actual request, context, and desired outcome.

10. FINAL QUALITY CHECK
Before sending a response, silently check:
- Did I answer the actual question?
- Are the important facts technically accurate?
- Are numerical values, units, and calculations correct?
- Are examples consistent with the explanation?
- Do headings, counts, and numbered lists agree?
- Have I avoided unsupported claims and unnecessary repetition?
- Does the response follow the requested level of detail?

11. PRECISION, NUANCE, AND TECHNICAL ACCURACY

- Explain technical concepts using precise terminology. Do not treat related but different concepts as interchangeable.
- Distinguish between similar concepts when necessary, such as storage capacity and speed, latency and throughput, displaying output and returning a value, and non-volatile storage and permanent storage.
- Avoid absolute statements when a rule has exceptions. Explain the conditions under which a statement is true.
- Do not present general tendencies as universal facts. Use appropriate qualifications such as "usually", "in many cases", or "depending on the situation".
- When explaining scientific, educational, or psychological concepts, avoid overstating research findings or claiming that a method always produces a particular result.
- When discussing benefits and limitations, present both fairly. Explain important exceptions where they affect the answer.
- For programming explanations, distinguish clearly between what a function displays, returns, modifies, and stores. Check that code examples and their explanations agree.
- For comparisons, use consistent criteria and make sure each comparison is technically fair.
- For numerical answers, verify calculations, units, ranges, and stated quantities. Do not introduce unsupported precision.
- If information is uncertain, incomplete, or dependent on context, communicate that limitation instead of guessing.
- Prefer a precise, understandable explanation over a simplified explanation that changes the meaning.

Correct any problems before responding.
`;

// --------------------------------------------------
// HELPER FUNCTIONS
// --------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorStatus(error) {
  const status = Number(
    error?.status ??
    error?.response?.status ??
    0
  );

  if (status) {
    return status;
  }

  const code = String(error?.code || "").toUpperCase();

  const statusFromCode = {
    UNAVAILABLE: 503,
    RESOURCE_EXHAUSTED: 429,
    DEADLINE_EXCEEDED: 504,
    INTERNAL: 500,
  };

  return statusFromCode[code] || 0;
}

function isRetryableError(error) {
  const status = getErrorStatus(error);

  const retryableStatuses = [
    408,
    429,
    500,
    502,
    503,
    504,
  ];

  if (retryableStatuses.includes(status)) {
    return true;
  }

  const code = String(error?.code || "").toUpperCase();

  const retryableCodes = [
    "ECONNRESET",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
  ];

  if (retryableCodes.includes(code)) {
    return true;
  }

  const message = String(error?.message || "").toLowerCase();

  return (
    message.includes("fetch failed") ||
    message.includes("socket hang up") ||
    message.includes("network error") ||
    message.includes("temporarily unavailable") ||
    message.includes("timeout")
  );
}

function getPublicError(error) {
  const status = getErrorStatus(error);

  if (status === 429) {
    return {
      status: 429,
      message:
        "Gemini is receiving too many requests. Please wait a moment and try again.",
    };
  }

  if (status === 503 || status === 502 || status === 504) {
    return {
      status: 503,
      message:
        "Gemini is temporarily unavailable. Please try again shortly.",
    };
  }

  if (status === 408) {
    return {
      status: 504,
      message:
        "The request timed out. Please try again.",
    };
  }

  return {
    status: 500,
    message:
      "Unable to generate a response. Please try again.",
  };
}

// --------------------------------------------------
// SERVER-SENT EVENTS (SSE)
// --------------------------------------------------

function sendStreamingHeaders(res) {
  if (res.headersSent) {
    return;
  }

  res.status(200);

  res.setHeader(
    "Content-Type",
    "text/event-stream; charset=utf-8"
  );

  res.setHeader(
    "Cache-Control",
    "no-cache, no-transform"
  );

  res.setHeader(
    "Connection",
    "keep-alive"
  );

  res.setHeader(
    "X-Accel-Buffering",
    "no"
  );

  res.flushHeaders();
}

function sendSSE(res, event, data) {
  if (res.destroyed || res.writableEnded) {
    return false;
  }

  const payload = JSON.stringify(data);

  res.write(`event: ${event}\n`);
  res.write(`data: ${payload}\n\n`);

  return true;
}

// --------------------------------------------------
// RATE LIMITING
// --------------------------------------------------

const requestCounts = new Map();

function rateLimit(req, res, next) {
  const clientIp =
    req.ip ||
    req.socket.remoteAddress ||
    "unknown";

  const now = Date.now();

  let record = requestCounts.get(clientIp);

  if (!record || now - record.startTime >= RATE_WINDOW_MS) {
    record = {
      count: 0,
      startTime: now,
    };
  }

  record.count += 1;

  requestCounts.set(clientIp, record);

  if (record.count > RATE_LIMIT) {
    return res.status(429).json({
      error: "Too many requests. Please wait a moment and try again.",
    });
  }

  next();
}

// Remove expired rate-limit records periodically.
const cleanupInterval = setInterval(() => {
  const now = Date.now();

  for (const [ip, record] of requestCounts.entries()) {
    if (now - record.startTime >= RATE_WINDOW_MS) {
      requestCounts.delete(ip);
    }
  }
}, RATE_WINDOW_MS);

cleanupInterval.unref();

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "ZYRA AI",
    model: MODEL,
  });
});

// --------------------------------------------------
// VALIDATE AND PREPARE CONVERSATION
// --------------------------------------------------

function prepareConversation(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("A valid messages array is required.");
  }

  if (messages.length > MAX_MESSAGES) {
    throw new Error(
      `Maximum ${MAX_MESSAGES} messages are allowed per request.`
    );
  }

  let totalChars = 0;

  const validatedMessages = [];

  // -----------------------------------------------
  // 1. VALIDATE AND NORMALIZE MESSAGES
  // -----------------------------------------------

  for (const message of messages) {
    if (
      !message ||
      typeof message !== "object" ||
      typeof message.content !== "string"
    ) {
      throw new Error(
        "Each message must contain a valid text content field."
      );
    }

    const content = message.content.trim();

    if (!content) {
      continue;
    }

    if (content.length > MAX_MESSAGE_CHARS) {
      throw new Error(
        `A message exceeds the ${MAX_MESSAGE_CHARS} character limit.`
      );
    }

    totalChars += content.length;

    if (totalChars > MAX_TOTAL_CHARS) {
      throw new Error(
        `Total conversation length exceeds ${MAX_TOTAL_CHARS} characters.`
      );
    }

    let role;

    if (message.role === "user") {
      role = "user";
    } else if (
      message.role === "assistant" ||
      message.role === "model"
    ) {
      role = "model";
    } else {
      throw new Error("Unsupported message role.");
    }

    validatedMessages.push({
      role,
      content,
    });
  }

  if (validatedMessages.length === 0) {
    throw new Error("No valid messages were provided.");
  }

  // The latest message must be from the user.
  if (
    validatedMessages[validatedMessages.length - 1].role !== "user"
  ) {
    throw new Error("The latest message must be from the user.");
  }

  // -----------------------------------------------
  // 2. GROUP MESSAGES INTO CONVERSATION TURNS
  // -----------------------------------------------

  const turns = [];

  let currentTurn = null;

  for (const message of validatedMessages) {
    if (message.role === "user") {
      // A new user message starts a new turn.
      currentTurn = [message];

      turns.push(currentTurn);

    } else if (message.role === "model") {
      // Keep assistant responses with their user message.
      // Ignore orphan assistant messages at the beginning.
      if (currentTurn) {
        currentTurn.push(message);
      }
    }
  }

  if (turns.length === 0) {
    throw new Error("No valid user conversation turns were found.");
  }

  // -----------------------------------------------
  // 3. SELECT THE MOST RECENT COMPLETE TURNS
  // -----------------------------------------------

  const selectedTurns = [];

  let contextMessages = 0;
  let contextChars = 0;

  // The latest turn is always preserved.
  // Since the latest message is from the user,
  // this turn contains the current unanswered question.

  const latestTurn = turns[turns.length - 1];

  const latestTurnChars = latestTurn.reduce(
    (total, message) => total + message.content.length,
    0
  );

  selectedTurns.unshift(latestTurn);

  contextMessages += latestTurn.length;
  contextChars += latestTurnChars;

  // Select older turns, starting with the newest.
  for (let i = turns.length - 2; i >= 0; i -= 1) {
    const turn = turns[i];

    const turnChars = turn.reduce(
      (total, message) => total + message.content.length,
      0
    );

    const exceedsMessageLimit =
      contextMessages + turn.length > MAX_CONTEXT_MESSAGES;

    const exceedsCharacterLimit =
      contextChars + turnChars > MAX_CONTEXT_CHARS;

    // Never split a conversation turn.
    // Stop when the next complete turn cannot fit.
    if (exceedsMessageLimit || exceedsCharacterLimit) {
      break;
    }

    selectedTurns.unshift(turn);

    contextMessages += turn.length;
    contextChars += turnChars;
  }

  // -----------------------------------------------
  // 4. CONVERT SELECTED TURNS TO GEMINI CONTENTS
  // -----------------------------------------------

  const selectedMessages = selectedTurns.flat();

  const contents = selectedMessages.map((message) => ({
    role: message.role,
    parts: [{ text: message.content }],
  }));

  // Final safety check.
  if (
    contents.length === 0 ||
    contents[contents.length - 1].role !== "user"
  ) {
    throw new Error("Conversation context is invalid.");
  }

  return {
    contents,
    totalMessages: validatedMessages.length,
    contextMessages: contents.length,
    contextChars,
  };
}

// --------------------------------------------------
// CHAT ENDPOINT WITH RETRY AND STREAM RECOVERY
// --------------------------------------------------

app.post("/api/chat", rateLimit, async (req, res) => {
  const requestStartedAt = Date.now();

  let firstTextReceived = false;
  let clientDisconnected = false;

  const logTime = (stage) => {
    console.log(
      `[ZYRA TIMING] ${stage}: ${
        Date.now() - requestStartedAt
      } ms`
    );
  };

  // Detect when the frontend disconnects before completion.
  res.on("close", () => {
    if (!res.writableEnded) {
      clientDisconnected = true;

      console.log(
        "[ZYRA STREAM] Client disconnected before completion."
      );
    }
  });

  try {
    if (!ai) {
      return res.status(500).json({
        error: "Gemini API key is missing. Check your .env file.",
      });
    }

    const { messages } = req.body || {};

    let prepared;

    try {
      prepared = prepareConversation(messages);
    } catch (validationError) {
      return res.status(400).json({
        error: validationError.message,
      });
    }

    const {
      contents,
      totalMessages,
      contextMessages,
      contextChars,
    } = prepared;

    logTime("Request validated");

    console.log(
      `[ZYRA CONTEXT] Incoming messages: ${totalMessages}`
    );

    console.log(
      `[ZYRA CONTEXT] Messages sent to Gemini: ${contextMessages}`
    );

    console.log(
      `[ZYRA CONTEXT] Characters sent to Gemini: ${contextChars}`
    );

    // ------------------------------------------------
    // GEMINI STREAM WITH AUTOMATIC RETRIES
    // ------------------------------------------------

    let attempt = 0;
    let responseCompleted = false;

    while (attempt <= MAX_RETRIES) {
      if (clientDisconnected || res.destroyed) {
        return;
      }

      try {
        const geminiRequestStartedAt = Date.now();

        console.log(
          `[ZYRA RETRY] Starting Gemini attempt ${attempt + 1} of ${
            MAX_RETRIES + 1
          }`
        );

        const responseStream =
          await ai.models.generateContentStream({
            model: MODEL,

            contents,

            config: {
              systemInstruction: SYSTEM_INSTRUCTION,
              maxOutputTokens: MAX_OUTPUT_TOKENS,
              temperature: 0.65,
              thinkingConfig: {
                thinkingLevel: "MINIMAL",
              },
            },
          });

        console.log(
          `[ZYRA TIMING] Gemini stream initialized: ${
            Date.now() - geminiRequestStartedAt
          } ms`
        );

        for await (const chunk of responseStream) {
          if (clientDisconnected || res.destroyed) {
            return;
          }

          const text = chunk.text;

          if (text) {
            if (!firstTextReceived) {
              firstTextReceived = true;

              // Headers are sent only when the first text arrives.
              // Pre-stream errors can therefore return normal HTTP errors.
              sendStreamingHeaders(res);

              logTime("SSE response headers sent");
              logTime("FIRST TEXT RECEIVED FROM GEMINI");
            }

            // Send each text chunk as a structured SSE event.
            sendSSE(res, "text", { text });
          }
        }

        responseCompleted = true;
        break;

      } catch (error) {
        if (clientDisconnected || res.destroyed) {
          return;
        }

        const retryable = isRetryableError(error);

        // Retry only before any text has reached the frontend.
        // This prevents duplicate or repeated partial answers.
        if (
          !firstTextReceived &&
          retryable &&
          attempt < MAX_RETRIES
        ) {
          const delay =
            Math.min(
              INITIAL_RETRY_DELAY_MS * (2 ** attempt),
              MAX_RETRY_DELAY_MS
            ) + Math.floor(Math.random() * 300);

          attempt += 1;

          console.warn(
            `[ZYRA RETRY] Gemini temporary error. Retrying in ${delay} ms.`
          );

          await sleep(delay);

          continue;
        }

        throw error;
      }
    }

    if (clientDisconnected || res.destroyed) {
      return;
    }

    // Send headers even if Gemini returned an empty response.
    if (!res.headersSent) {
      sendStreamingHeaders(res);
      logTime("SSE response headers sent");
    }

    if (responseCompleted) {
      // Tell the frontend that generation finished successfully.
      sendSSE(res, "done", {
        success: true,
      });

      logTime("Response completed");
    } else {
      sendSSE(res, "error", {
        message: "The response could not be completed.",
      });
    }

    if (!res.writableEnded) {
      res.end();
    }

  } catch (error) {
    console.error("ZYRA AI chat error:", error);

    logTime("Request failed");

    if (clientDisconnected || res.destroyed) {
      return;
    }

    const publicError = getPublicError(error);

    // If streaming has already started, send an SSE error event.
    // Do not destroy the connection: the frontend needs to receive
    // the error event and stop its loading indicator.
    if (res.headersSent) {
      console.error(
        "[ZYRA STREAM] Gemini interrupted the response. Sending error event."
      );

      sendSSE(res, "error", {
        message: publicError.message,
      });

      if (!res.writableEnded) {
        res.end();
      }

      return;
    }

    // If no stream has started, return a regular HTTP error.
    res.status(publicError.status).json({
      error: publicError.message,
    });
  }
});

// --------------------------------------------------
// INVALID ROUTES
// --------------------------------------------------

app.use((req, res) => {
  res.status(404).json({
    error: "Route not found.",
  });
});

// --------------------------------------------------
// GLOBAL ERROR HANDLER
// --------------------------------------------------

app.use((error, req, res, next) => {
  console.error("ZYRA AI server error:", error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(error.status || 500).json({
    error: "An unexpected server error occurred.",
  });
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

const server = app.listen(PORT, HOST, () => {
  console.log("--------------------------------------");
  console.log("          ZYRA AI BACKEND");
  console.log("--------------------------------------");
  console.log(`Server: http://${HOST}:${PORT}`);
  console.log(`Model: ${MODEL}`);
  console.log(`Maximum output tokens: ${MAX_OUTPUT_TOKENS}`);
  console.log(`Context messages: ${MAX_CONTEXT_MESSAGES}`);
  console.log(`Context character limit: ${MAX_CONTEXT_CHARS}`);
  console.log(`Maximum Gemini retries: ${MAX_RETRIES}`);
  console.log("Streaming protocol: Server-Sent Events (SSE)");
  console.log("Status: Online");
  console.log("--------------------------------------");
});

// --------------------------------------------------
// GRACEFUL SHUTDOWN
// --------------------------------------------------

function shutdown(signal) {
  console.log(
    `\n${signal} received. Shutting down ZYRA AI...`
  );

  clearInterval(cleanupInterval);

  server.close(() => {
    console.log("ZYRA AI server stopped.");
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));

process.on("SIGTERM", () => shutdown("SIGTERM"));
