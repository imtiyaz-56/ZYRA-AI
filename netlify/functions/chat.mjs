
import { GoogleGenAI } from "@google/genai";

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

const MODEL = "gemini-3.5-flash-lite";
const MAX_OUTPUT_TOKENS = 8192;

const MAX_MESSAGES = 50;
const MAX_MESSAGE_CHARS = 30000;
const MAX_TOTAL_CHARS = 100000;

const MAX_CONTEXT_MESSAGES = 12;
const MAX_CONTEXT_CHARS = 32000;

const MAX_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 5000;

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
- Explain technical concepts using precise terminology. Do not treat
  related but different concepts as interchangeable.
- Distinguish between similar concepts when necessary, such as storage
  capacity and speed, latency and throughput, displaying output and
  returning a value, and non-volatile storage and permanent storage.
- Avoid absolute statements when a rule has exceptions. Explain the
  conditions under which a statement is true.
- Do not present general tendencies as universal facts. Use appropriate
  qualifications such as "usually", "in many cases", or "depending
  on the situation".
- When explaining scientific, educational, or psychological concepts,
  avoid overstating research findings or claiming that a method always
  produces a particular result.
- When discussing benefits and limitations, present both fairly.
  Explain important exceptions where they affect the answer.
- For programming explanations, distinguish clearly between what a
  function displays, returns, modifies, and stores. Check that code
  examples and their explanations agree.
- For comparisons, use consistent criteria and make sure each
  comparison is technically fair.
- For numerical answers, verify calculations, units, ranges, and stated
  quantities. Do not introduce unsupported precision.
- If information is uncertain, incomplete, or dependent on context,
  communicate that limitation instead of guessing.
- Prefer a precise, understandable explanation over a simplified
  explanation that changes the meaning.

Correct any problems before responding.
`;

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorResponse(message, status) {
  return Response.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    }
  );
}

function getErrorStatus(error) {
  const status = Number(
    error?.status ??
    error?.response?.status ??
    0
  );

  if (status) return status;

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

  if ([408, 429, 500, 502, 503, 504].includes(status)) {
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

  if (retryableCodes.includes(code)) return true;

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

  if ([502, 503, 504].includes(status)) {
    return {
      status: 503,
      message:
        "Gemini is temporarily unavailable. Please try again shortly.",
    };
  }

  if (status === 408) {
    return {
      status: 504,
      message: "The request timed out. Please try again.",
    };
  }

  return {
    status: 500,
    message: "Unable to generate a response. Please try again.",
  };
}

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

    if (!content) continue;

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

    validatedMessages.push({ role, content });
  }

  if (validatedMessages.length === 0) {
    throw new Error("No valid messages were provided.");
  }

  if (
    validatedMessages[validatedMessages.length - 1].role !== "user"
  ) {
    throw new Error("The latest message must be from the user.");
  }

  // Group messages into complete conversation turns.
  const turns = [];
  let currentTurn = null;

  for (const message of validatedMessages) {
    if (message.role === "user") {
      currentTurn = [message];
      turns.push(currentTurn);
    } else if (currentTurn) {
      currentTurn.push(message);
    }
  }

  if (turns.length === 0) {
    throw new Error("No valid user conversation turns were found.");
  }

  // Preserve the latest turn and add older complete turns
  // while they fit within the context limits.
  const selectedTurns = [];
  let contextMessages = 0;
  let contextChars = 0;

  const latestTurn = turns[turns.length - 1];

  const latestTurnChars = latestTurn.reduce(
    (total, message) => total + message.content.length,
    0
  );

  selectedTurns.unshift(latestTurn);
  contextMessages += latestTurn.length;
  contextChars += latestTurnChars;

  for (let i = turns.length - 2; i >= 0; i -= 1) {
    const turn = turns[i];

    const turnChars = turn.reduce(
      (total, message) => total + message.content.length,
      0
    );

    if (
      contextMessages + turn.length > MAX_CONTEXT_MESSAGES ||
      contextChars + turnChars > MAX_CONTEXT_CHARS
    ) {
      break;
    }

    selectedTurns.unshift(turn);
    contextMessages += turn.length;
    contextChars += turnChars;
  }

  const selectedMessages = selectedTurns.flat();

  const contents = selectedMessages.map((message) => ({
    role: message.role,
    parts: [{ text: message.content }],
  }));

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
// SERVER-SENT EVENTS
// --------------------------------------------------

function formatSSE(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// --------------------------------------------------
// CHAT ENDPOINT
// --------------------------------------------------

export default async function handler(request) {
  if (request.method !== "POST") {
    return errorResponse("Method not allowed.", 405);
  }

  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    console.error("GEMINI_API_KEY is missing.");
    return errorResponse("AI service is not configured.", 500);
  }

  let body;

  try {
    body = await request.json();
  } catch {
    return errorResponse("Request body must be valid JSON.", 400);
  }

  let prepared;

  try {
    prepared = prepareConversation(body?.messages);
  } catch (error) {
    return errorResponse(error.message, 400);
  }

  const ai = new GoogleGenAI({ apiKey });
  const encoder = new TextEncoder();
  const signal = request.signal;

  const stream = new ReadableStream({
    async start(controller) {
      let firstTextReceived = false;
      let completed = false;
      let cancelled = false;

      const send = (event, data) => {
        if (cancelled || signal.aborted) return;

        try {
          controller.enqueue(
            encoder.encode(formatSSE(event, data))
          );
        } catch {
          cancelled = true;
        }
      };

      const finish = () => {
        if (cancelled) return;

        try {
          controller.close();
        } catch {
          // The client may already have disconnected.
        }
      };

      const onAbort = () => {
        cancelled = true;
      };

      signal.addEventListener("abort", onAbort, { once: true });

      try {
        let attempt = 0;

        while (attempt <= MAX_RETRIES && !cancelled) {
          try {
            const geminiStream =
              await ai.models.generateContentStream({
                model: MODEL,
                contents: prepared.contents,
                config: {
                  systemInstruction: SYSTEM_INSTRUCTION,
                  maxOutputTokens: MAX_OUTPUT_TOKENS,
                  temperature: 0.65,
                  thinkingConfig: {
                    thinkingLevel: "MINIMAL",
                  },
                },
              });

            for await (const chunk of geminiStream) {
              if (cancelled || signal.aborted) return;

              if (chunk.text) {
                firstTextReceived = true;
                send("text", { text: chunk.text });
              }
            }

            completed = true;
            break;
          } catch (error) {
            if (cancelled || signal.aborted) return;

            const canRetry =
              !firstTextReceived &&
              isRetryableError(error) &&
              attempt < MAX_RETRIES;

            if (!canRetry) {
              throw error;
            }

            const delay =
              Math.min(
                INITIAL_RETRY_DELAY_MS * (2 ** attempt),
                MAX_RETRY_DELAY_MS
              ) + Math.floor(Math.random() * 300);

            attempt += 1;

            console.warn(
              `[ZYRA RETRY] Temporary Gemini error. Retrying in ${delay} ms.`
            );

            await sleep(delay);
          }
        }

        if (cancelled || signal.aborted) return;

        if (completed) {
          send("done", { success: true });
        } else {
          send("error", {
            message: "The response could not be completed.",
          });
        }
      } catch (error) {
        console.error("ZYRA Netlify chat error:", {
          name: error?.name || "Error",
          status: getErrorStatus(error) || "unknown",
        });

        if (!cancelled && !signal.aborted) {
          const publicError = getPublicError(error);

          send("error", {
            message: publicError.message,
          });
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        finish();
      }
    },

    cancel() {
      // Stop work when the browser closes the stream.
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}