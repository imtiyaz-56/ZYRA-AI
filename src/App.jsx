
import { useEffect, useId, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import mermaid from "mermaid";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import mammoth from "mammoth/mammoth.browser";
import Auth from "./Auth";
import { supabase } from "./supabase";
import "./App.css";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_EXTRACTED_CHARS = 28000;
const ACCEPTED_FILES = ".txt,.pdf,.docx";

// Conversation context limits.
// Keep MAX_REQUEST_MESSAGES aligned with the backend limit.
const MAX_REQUEST_MESSAGES = 50;

const WELCOME_MESSAGE = {
  role: "assistant",
  content: "Hello! 👋 I'm your AI assistant. How can I help you today?",
};

// --------------------------------------------------
// CONVERSATION CONTEXT PREPARATION
// --------------------------------------------------

function prepareRequestMessages(sourceMessages) {
  if (!Array.isArray(sourceMessages)) return [];

  const validMessages = sourceMessages
    .filter((message) => {
      if (!message || typeof message.content !== "string") {
        return false;
      }

      if (!["user", "assistant"].includes(message.role)) {
        return false;
      }

      if (!message.content.trim()) {
        return false;
      }

      // Do not send the initial welcome message to Gemini.
      if (message.content === WELCOME_MESSAGE.content) {
        return false;
      }

      // Do not use incomplete or failed assistant responses
      // as conversation context.
      if (message.role === "assistant" && message.error) {
        return false;
      }

      return true;
    })
    .map((message) => ({
      role: message.role,
      content: message.content.trim(),
    }));

  // Keep the most recent messages within the backend limit.
  const recentMessages = validMessages.slice(
    -MAX_REQUEST_MESSAGES
  );

  // The conversation must start with a user message.
  // Remove any isolated assistant messages at the beginning.
  while (
    recentMessages.length > 0 &&
    recentMessages[0].role !== "user"
  ) {
    recentMessages.shift();
  }

  return recentMessages;
}

// --------------------------------------------------
// SSE STREAM READER
// --------------------------------------------------

async function consumeAIStream(response, onText) {
  if (!response.body) {
    throw new Error("Streaming is not supported by this response.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  let buffer = "";
  let fullReply = "";
  let streamCompleted = false;
  let streamError = null;

  function processEvent(eventBlock) {
    const lines = eventBlock.split(/\r?\n/);

    let eventName = "message";
    const dataLines = [];

    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;

      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (!dataLines.length) return;

    let data;

    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      throw new Error("The server sent an invalid streaming response.");
    }

    if (eventName === "text") {
      if (typeof data.text === "string" && data.text) {
        fullReply += data.text;
        onText(fullReply);
      }
    } else if (eventName === "done") {
      if (data.success === true) {
        streamCompleted = true;
      } else {
        streamError = "The AI response could not be completed.";
      }
    } else if (eventName === "error") {
      streamError =
        data.message || "Gemini interrupted the response.";
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read();

      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by a blank line.
      let separatorIndex;

      while (
        (separatorIndex = buffer.search(/\r?\n\r?\n/)) !== -1
      ) {
        const eventBlock = buffer.slice(0, separatorIndex);
        const separator = buffer.match(/\r?\n\r?\n/);

        buffer = buffer.slice(
          separatorIndex + (separator ? separator[0].length : 2)
        );

        processEvent(eventBlock);
      }
    }

    buffer += decoder.decode();

    // Process a final event if the stream ended without a trailing blank line.
    if (buffer.trim()) {
      processEvent(buffer);
    }

    if (streamError) {
      throw new Error(streamError);
    }

    if (!streamCompleted) {
      throw new Error(
        "The connection ended before the AI finished its response. Please retry."
      );
    }

    if (!fullReply.trim()) {
      throw new Error("Gemini returned an empty response.");
    }

    return fullReply;
  } finally {
    reader.releaseLock();
  }
}

// --------------------------------------------------
// MERMAID DIAGRAM
// --------------------------------------------------

function MermaidDiagram({ chart }) {
  const containerRef = useRef(null);
  const reactId = useId();
  const [renderError, setRenderError] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function renderDiagram() {
      if (!containerRef.current || !chart.trim()) return;

      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "neutral",
        });

        const safeId = `mermaid-${reactId.replace(
          /[^a-zA-Z0-9_-]/g,
          ""
        )}`;

        const result = await mermaid.render(safeId, chart);

        if (cancelled || !containerRef.current) return;

        containerRef.current.innerHTML = result.svg;
        setRenderError(false);
      } catch (error) {
        console.warn("Could not render Mermaid diagram:", error);

        if (!cancelled) setRenderError(true);
      }
    }

    renderDiagram();

    return () => {
      cancelled = true;
    };
  }, [chart, reactId]);

  return (
    <div className="mermaid-diagram" ref={containerRef}>
      {renderError ? (
        <pre>
          <code>{chart}</code>
        </pre>
      ) : null}
    </div>
  );
}

// --------------------------------------------------
// MAIN CHAT APPLICATION
// --------------------------------------------------

function ChatApp({ user, onLogOut }) {
  const storageKey = `zyra-active-chat-${user.id}`;
  const activeConversationKey = `zyra-active-conversation-${user.id}`;
  const displayName =
    user.user_metadata?.full_name ||
    user.user_metadata?.name ||
    user.email?.split("@")[0] ||
    "User";
  const avatarInitial = displayName.trim().charAt(0).toUpperCase() || "U";

  const [generating, setGenerating] = useState(false);
  const [input, setInput] = useState("");
  const [copiedIndex, setCopiedIndex] = useState(null);
  const [editingMessageIndex, setEditingMessageIndex] = useState(null);
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [fileError, setFileError] = useState("");
  const [readingFiles, setReadingFiles] = useState(false);

  // Retry state for interrupted Gemini responses.
  const [retryData, setRetryData] = useState(null);

  // Supabase conversation history.
  const [conversationId, setConversationId] = useState(() => {
    return sessionStorage.getItem(activeConversationKey) || null;
  });

  const [conversations, setConversations] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingConversationId, setLoadingConversationId] = useState(null);
  const [historyError, setHistoryError] = useState("");

  // Conversation management.
  const [renamingConversationId, setRenamingConversationId] = useState(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [historyActionLoading, setHistoryActionLoading] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem("zyra-appearance") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });

  const profileMenuRef = useRef(null);
  const fileInputRef = useRef(null);
  const inputRef = useRef(null);
  const renameInputRef = useRef(null);
  const wasGeneratingRef = useRef(false);
  const abortControllerRef = useRef(null);
  const generationIdRef = useRef(0);
  const messagesRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);

  // Restore the current tab's locally cached messages.
  const [messages, setMessages] = useState(() => {
    try {
      const savedMessages = sessionStorage.getItem(storageKey);

      if (savedMessages) {
        const parsedMessages = JSON.parse(savedMessages);

        if (Array.isArray(parsedMessages) && parsedMessages.length > 0) {
          return parsedMessages;
        }
      }
    } catch (error) {
      console.warn("Could not restore chat history:", error);
    }

    return [WELCOME_MESSAGE];
  });

  // Apply and persist the selected appearance.
  useEffect(() => {
    document.documentElement.dataset.zyraTheme = theme;
    try {
      localStorage.setItem("zyra-appearance", theme);
    } catch (error) {
      console.warn("Could not save appearance preference:", error);
    }
  }, [theme]);

  // Close the profile menu when clicking outside it or pressing Escape.
  useEffect(() => {
    function handleOutsideClick(event) {
      if (
        profileMenuRef.current &&
        !profileMenuRef.current.contains(event.target)
      ) {
        setProfileMenuOpen(false);
      }
    }

    function handleEscape(event) {
      if (event.key === "Escape") setProfileMenuOpen(false);
    }

    document.addEventListener("pointerdown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("pointerdown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  // Keep focus in the message box after generation.
  useEffect(() => {
    if (wasGeneratingRef.current && !generating) {
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }

    wasGeneratingRef.current = generating;
  }, [generating]);

  // Focus the rename input when rename mode starts.
  useEffect(() => {
    if (renamingConversationId) {
      window.requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renamingConversationId]);

  // Save a local backup for this browser tab.
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(messages));
    } catch (error) {
      console.warn("Could not save local chat history:", error);
    }
  }, [messages, storageKey]);

  // Keep the current conversation ID in this browser tab.
  useEffect(() => {
    try {
      if (conversationId) {
        sessionStorage.setItem(activeConversationKey, conversationId);
      } else {
        sessionStorage.removeItem(activeConversationKey);
      }
    } catch (error) {
      console.warn("Could not save active conversation:", error);
    }
  }, [conversationId, activeConversationKey]);

  // Auto-scroll while the user is already near the bottom.
  useEffect(() => {
    const container = messagesRef.current;

    if (!container || !shouldAutoScrollRef.current) return;

    container.scrollTop = container.scrollHeight;
  }, [messages]);

  function handleMessagesScroll() {
    const container = messagesRef.current;
    if (!container) return;

    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;

    shouldAutoScrollRef.current = distanceFromBottom < 80;
  }

  // ------------------------------------------------
  // CONVERSATION HISTORY
  // ------------------------------------------------

  async function loadConversationList() {
    setHistoryLoading(true);
    setHistoryError("");

    try {
      const { data, error } = await supabase
        .from("conversations")
        .select("id, title, created_at, updated_at")
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false });

      if (error) throw error;

      setConversations(data || []);
    } catch (error) {
      console.error("Could not load conversations:", error);
      setHistoryError(error.message || "Could not load chat history.");
    } finally {
      setHistoryLoading(false);
    }
  }

  // Fetch conversation history when the app opens.
  useEffect(() => {
    let active = true;

    async function initializeHistory() {
      setHistoryLoading(true);

      try {
        const { data, error } = await supabase
          .from("conversations")
          .select("id, title, created_at, updated_at")
          .eq("user_id", user.id)
          .order("updated_at", { ascending: false });

        if (error) throw error;
        if (!active) return;

        setConversations(data || []);

        const savedConversationId = sessionStorage.getItem(
          activeConversationKey
        );

        if (savedConversationId) {
          const { data: savedMessages, error: messagesError } =
            await supabase
              .from("messages")
              .select("id, conversation_id, role, content, created_at")
              .eq("conversation_id", savedConversationId)
              .eq("user_id", user.id)
              .order("created_at", { ascending: true });

          if (messagesError) throw messagesError;
          if (!active) return;

          const matchingConversation = (data || []).some(
            (item) => item.id === savedConversationId
          );

          if (matchingConversation) {
            setConversationId(savedConversationId);
            setRetryData(null);

            if (savedMessages?.length) {
              setMessages(
                savedMessages.map((message) => ({
                  ...message,
                  displayContent: message.content,
                }))
              );
            } else {
              setMessages([WELCOME_MESSAGE]);
            }
          } else {
            setConversationId(null);
            setMessages([WELCOME_MESSAGE]);
          }
        }
      } catch (error) {
        console.error("Could not initialize chat history:", error);

        if (active) {
          setHistoryError(
            error.message || "Could not initialize conversation history."
          );
        }
      } finally {
        if (active) setHistoryLoading(false);
      }
    }

    initializeHistory();

    return () => {
      active = false;
    };
  }, [user.id, activeConversationKey]);

  // Create a conversation in Supabase.
  async function createConversation(firstMessage) {
    const title =
      firstMessage.trim().replace(/\s+/g, " ").slice(0, 55) || "New Chat";

    const { data, error } = await supabase
      .from("conversations")
      .insert({
        user_id: user.id,
        title,
      })
      .select("id, title, created_at, updated_at")
      .single();

    if (error) throw error;

    setConversationId(data.id);
    setConversations((previous) => [data, ...previous]);

    return data.id;
  }

  // Save one message to Supabase.
  async function saveMessage(targetConversationId, role, content) {
    const { data, error } = await supabase
      .from("messages")
      .insert({
        conversation_id: targetConversationId,
        user_id: user.id,
        role,
        content,
      })
      .select("id, conversation_id, role, content, created_at")
      .single();

    if (error) throw error;

    return data;
  }

  // Update the conversation's last-updated timestamp.
  async function updateConversationTimestamp(targetConversationId) {
    const now = new Date().toISOString();

    const { error } = await supabase
      .from("conversations")
      .update({ updated_at: now })
      .eq("id", targetConversationId)
      .eq("user_id", user.id);

    if (error) throw error;

    setConversations((previous) =>
      previous
        .map((conversation) =>
          conversation.id === targetConversationId
            ? { ...conversation, updated_at: now }
            : conversation
        )
        .sort(
          (a, b) =>
            new Date(b.updated_at).getTime() -
            new Date(a.updated_at).getTime()
        )
    );
  }

  // ------------------------------------------------
  // RENAME CONVERSATION
  // ------------------------------------------------

  function startRenameConversation(conversation) {
    if (generating || historyActionLoading || loadingConversationId) return;

    setHistoryError("");
    setRenamingConversationId(conversation.id);
    setRenameTitle(conversation.title || "");
  }

  function cancelRenameConversation() {
    setRenamingConversationId(null);
    setRenameTitle("");
  }

  async function saveRenameConversation(targetConversationId) {
    const newTitle = renameTitle.trim().replace(/\s+/g, " ");

    if (!newTitle) {
      setHistoryError("Conversation title cannot be empty.");
      return;
    }

    if (newTitle.length > 100) {
      setHistoryError("Conversation title cannot exceed 100 characters.");
      return;
    }

    setHistoryActionLoading(true);
    setHistoryError("");

    try {
      const now = new Date().toISOString();

      const { data, error } = await supabase
        .from("conversations")
        .update({
          title: newTitle,
          updated_at: now,
        })
        .eq("id", targetConversationId)
        .eq("user_id", user.id)
        .select("id, title, created_at, updated_at")
        .single();

      if (error) throw error;

      setConversations((previous) =>
        previous
          .map((conversation) =>
            conversation.id === targetConversationId
              ? data
              : conversation
          )
          .sort(
            (a, b) =>
              new Date(b.updated_at).getTime() -
              new Date(a.updated_at).getTime()
          )
      );

      setRenamingConversationId(null);
      setRenameTitle("");
    } catch (error) {
      console.error("Could not rename conversation:", error);
      setHistoryError(error.message || "Could not rename this conversation.");
    } finally {
      setHistoryActionLoading(false);
    }
  }

  // ------------------------------------------------
  // DELETE CONVERSATION
  // ------------------------------------------------

  async function deleteConversation(targetConversationId) {
    if (generating || historyActionLoading || loadingConversationId) return;

    const conversation = conversations.find(
      (item) => item.id === targetConversationId
    );

    const title = conversation?.title || "this conversation";

    const confirmed = window.confirm(
      `Are you sure you want to delete "${title}"?\n\nThis will permanently delete the conversation and all its saved messages.`
    );

    if (!confirmed) return;

    setHistoryActionLoading(true);
    setHistoryError("");

    try {
      const { error: messagesError } = await supabase
        .from("messages")
        .delete()
        .eq("conversation_id", targetConversationId)
        .eq("user_id", user.id);

      if (messagesError) throw messagesError;

      const { error: conversationError } = await supabase
        .from("conversations")
        .delete()
        .eq("id", targetConversationId)
        .eq("user_id", user.id);

      if (conversationError) throw conversationError;

      setConversations((previous) =>
        previous.filter((item) => item.id !== targetConversationId)
      );

      if (renamingConversationId === targetConversationId) {
        setRenamingConversationId(null);
        setRenameTitle("");
      }

      if (conversationId === targetConversationId) {
        generationIdRef.current += 1;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;

        setGenerating(false);
        setRetryData(null);
        setConversationId(null);
        setMessages([WELCOME_MESSAGE]);
        setInput("");
        setSelectedFiles([]);
        setFileError("");
        setEditingMessageIndex(null);
        setCopiedIndex(null);

        sessionStorage.removeItem(storageKey);
        sessionStorage.removeItem(activeConversationKey);

        shouldAutoScrollRef.current = true;
      }
    } catch (error) {
      console.error("Could not delete conversation:", error);
      setHistoryError(error.message || "Could not delete this conversation.");
    } finally {
      setHistoryActionLoading(false);
    }
  }

  // ------------------------------------------------
  // OPEN EXISTING CONVERSATION
  // ------------------------------------------------

  async function openConversation(targetConversationId) {
    if (
      generating ||
      loadingConversationId ||
      historyActionLoading ||
      renamingConversationId
    ) {
      return;
    }

    setLoadingConversationId(targetConversationId);
    setHistoryError("");

    try {
      const { data, error } = await supabase
        .from("messages")
        .select("id, conversation_id, role, content, created_at")
        .eq("conversation_id", targetConversationId)
        .eq("user_id", user.id)
        .order("created_at", { ascending: true });

      if (error) throw error;

      generationIdRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;

      setGenerating(false);
      setRetryData(null);
      setConversationId(targetConversationId);

      if (data?.length) {
        setMessages(
          data.map((message) => ({
            ...message,
            displayContent: message.content,
          }))
        );
      } else {
        setMessages([WELCOME_MESSAGE]);
      }

      setEditingMessageIndex(null);
      setInput("");
      setSelectedFiles([]);
      shouldAutoScrollRef.current = true;
      setSidebarOpen(false);
    } catch (error) {
      console.error("Could not open conversation:", error);
      setHistoryError(error.message || "Could not open this conversation.");
    } finally {
      setLoadingConversationId(null);
    }
  }

  // ------------------------------------------------
  // START NEW CHAT
  // ------------------------------------------------

  function startNewChat() {
    if (historyActionLoading) return;

    if (generating) {
      generationIdRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      setGenerating(false);
    }

    cancelRenameConversation();

    setRetryData(null);
    setConversationId(null);
    setMessages([WELCOME_MESSAGE]);
    setInput("");
    setSelectedFiles([]);
    setFileError("");
    setEditingMessageIndex(null);
    setCopiedIndex(null);
    shouldAutoScrollRef.current = true;
    setSidebarOpen(false);
  }

  // ------------------------------------------------
  // FILE EXTRACTION
  // ------------------------------------------------

  async function extractFileText(file) {
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`${file.name} is larger than the 50 MB limit.`);
    }

    const extension = file.name.toLowerCase().split(".").pop();
    let extracted = "";

    if (extension === "txt") {
      extracted = await file.text();
    } else if (extension === "pdf") {
      const data = new Uint8Array(await file.arrayBuffer());
      const pdf = await pdfjsLib.getDocument({ data }).promise;
      const pages = [];

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();

        pages.push(content.items.map((item) => item.str).join(" "));

        if (pages.join("\n").length > MAX_EXTRACTED_CHARS) break;
      }

      extracted = pages.join("\n");
    } else if (extension === "docx") {
      const result = await mammoth.extractRawText({
        arrayBuffer: await file.arrayBuffer(),
      });

      extracted = result.value;
    } else {
      throw new Error(
        `${file.name}: only PDF, TXT, and DOCX files are supported.`
      );
    }

    extracted = extracted.trim();

    if (!extracted) {
      throw new Error(`${file.name} contains no extractable text.`);
    }

    if (extracted.length > MAX_EXTRACTED_CHARS) {
      extracted = `${extracted.slice(
        0,
        MAX_EXTRACTED_CHARS
      )}\n[Document text truncated at 28,000 characters.]`;
    }

    return { name: file.name, text: extracted };
  }

  async function handleFilesSelected(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";

    if (!files.length) return;

    setFileError("");
    setReadingFiles(true);

    try {
      const extractedFiles = await Promise.all(files.map(extractFileText));

      setSelectedFiles((previous) => [...previous, ...extractedFiles]);
    } catch (error) {
      setFileError(error.message || "Could not read the selected file.");
    } finally {
      setReadingFiles(false);
    }
  }

  function removeSelectedFile(index) {
    setSelectedFiles((previous) =>
      previous.filter((_, fileIndex) => fileIndex !== index)
    );
  }

  // ------------------------------------------------
  // RETRY AN INTERRUPTED RESPONSE
  // ------------------------------------------------

  async function retryLastResponse() {
    if (!retryData || generating) return;

    const {
      messages: retryMessages,
      conversationId: retryConversationId,
      assistantIndex,
    } = retryData;

    if (
      !retryMessages?.length ||
      !retryConversationId ||
      retryMessages[retryMessages.length - 1]?.role !== "user"
    ) {
      setHistoryError(
        "Unable to retry this response. Please send your message again."
      );
      return;
    }

    setGenerating(true);
    setHistoryError("");

    const currentGenerationId = ++generationIdRef.current;
    const controller = new AbortController();

    abortControllerRef.current = controller;

    // Remove the partial answer and its error before retrying.
    setMessages((previous) => {
      const updated = [...previous];

      if (updated[assistantIndex]?.role === "assistant") {
        updated[assistantIndex] = {
          ...updated[assistantIndex],
          content: "",
          error: null,
        };
      }

      return updated;
    });

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: retryMessages,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let errorMessage = "Unable to retry the AI response.";

        try {
          const data = await response.json();
          errorMessage = data?.error || errorMessage;
        } catch {
          // The server may return a non-JSON error.
        }

        throw new Error(errorMessage);
      }

      const fullReply = await consumeAIStream(response, (partialReply) => {
        if (currentGenerationId !== generationIdRef.current) return;

        setMessages((previous) => {
          const updated = [...previous];

          if (updated[assistantIndex]?.role === "assistant") {
            updated[assistantIndex] = {
              ...updated[assistantIndex],
              content: partialReply,
              error: null,
            };
          }

          return updated;
        });
      });

      if (currentGenerationId !== generationIdRef.current) return;

      // Save only after the complete SSE response has arrived.
      await saveMessage(retryConversationId, "assistant", fullReply);

      if (currentGenerationId !== generationIdRef.current) return;

      setMessages((previous) => {
        const updated = [...previous];

        if (updated[assistantIndex]?.role === "assistant") {
          updated[assistantIndex] = {
            ...updated[assistantIndex],
            content: fullReply,
            error: null,
          };
        }

        return updated;
      });

      setRetryData(null);

      // A timestamp failure should not turn a successfully saved answer
      // into a failed response that could be inserted again.
      try {
        await updateConversationTimestamp(retryConversationId);
      } catch (timestampError) {
        console.error(
          "Could not update conversation timestamp:",
          timestampError
        );
      }
    } catch (error) {
      if (currentGenerationId !== generationIdRef.current) return;
      if (error.name === "AbortError") return;

      console.error("Retry failed:", error);

      setMessages((previous) => {
        const updated = [...previous];

        if (updated[assistantIndex]?.role === "assistant") {
          updated[assistantIndex] = {
            ...updated[assistantIndex],
            error: error.message || "The response could not be completed.",
          };
        }

        return updated;
      });
    } finally {
      if (currentGenerationId === generationIdRef.current) {
        setGenerating(false);
        abortControllerRef.current = null;
      }
    }
  }

  // ------------------------------------------------
  // SEND MESSAGE
  // ------------------------------------------------

  async function sendMessage() {
    const text = input.trim();

    if ((!text && selectedFiles.length === 0) || generating || readingFiles) {
      return;
    }

    const fileContext = selectedFiles
      .map(
        (file) =>
          `\n\n--- Attached document: ${file.name} ---\n${file.text}`
      )
      .join("");

    const backendText = `${
      text || "Please read and analyze the attached document(s)."
    }${fileContext}`;

    const displayText = [
      text,
      ...selectedFiles.map((file) => `📎 ${file.name}`),
    ]
      .filter(Boolean)
      .join("\n");

    setInput("");
    setSelectedFiles([]);
    setGenerating(true);
    setHistoryError("");
    setRetryData(null);

    shouldAutoScrollRef.current = true;

    const currentGenerationId = ++generationIdRef.current;
    const controller = new AbortController();

    abortControllerRef.current = controller;

    const userMessage = {
      role: "user",
      content: backendText,
      displayContent: displayText,
    };

    const priorMessages =
      editingMessageIndex === null
        ? messages
        : messages.slice(0, editingMessageIndex);

    let activeConversationId = conversationId;
    let retryRequest = null;

    setMessages([
      ...priorMessages,
      userMessage,
      { role: "assistant", content: "" },
    ]);

    const assistantIndex = priorMessages.length + 1;

    const wasEditing = editingMessageIndex !== null;
    const editedMessage = wasEditing ? messages[editingMessageIndex] : null;

    setEditingMessageIndex(null);

    try {
      // Create a conversation the first time the user sends a message.
      if (!activeConversationId) {
        activeConversationId = await createConversation(backendText);

        const previousMessages = prepareRequestMessages(priorMessages);

        for (const message of previousMessages) {
          await saveMessage(
            activeConversationId,
            message.role,
            message.content
          );
        }
      }

      // When editing, remove the selected message and all later messages
      // from the saved conversation before saving the replacement.
      if (wasEditing && editedMessage?.id) {
        const messagesToDelete = messages
          .slice(editingMessageIndex)
          .map((message) => message.id)
          .filter(Boolean);

        if (messagesToDelete.length) {
          const { error: deleteError } = await supabase
            .from("messages")
            .delete()
            .eq("conversation_id", activeConversationId)
            .eq("user_id", user.id)
            .in("id", messagesToDelete);

          if (deleteError) throw deleteError;
        }
      }

      // Save the user's message once.
      await saveMessage(activeConversationId, "user", backendText);
      await updateConversationTimestamp(activeConversationId);

      // Prepare a clean, bounded request history for Gemini.
      const conversation = prepareRequestMessages([
        ...priorMessages,
        userMessage,
      ]);

      if (
        conversation.length === 0 ||
        conversation[conversation.length - 1].role !== "user"
      ) {
        throw new Error(
          "The conversation context is invalid. Please send your message again."
        );
      }

      // Keep the exact request data for a possible retry.
      retryRequest = {
        messages: conversation,
        conversationId: activeConversationId,
        assistantIndex,
      };

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: conversation,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let errorMessage = "Unable to get an AI response.";

        try {
          const data = await response.json();
          errorMessage = data?.error || errorMessage;
        } catch {
          // The server may return a non-JSON error.
        }

        throw new Error(errorMessage);
      }

      const fullReply = await consumeAIStream(response, (partialReply) => {
        if (currentGenerationId !== generationIdRef.current) return;

        setMessages((previous) => {
          const updated = [...previous];

          if (updated[assistantIndex]?.role === "assistant") {
            updated[assistantIndex] = {
              ...updated[assistantIndex],
              content: partialReply,
              error: null,
            };
          }

          return updated;
        });
      });

      if (currentGenerationId !== generationIdRef.current) return;

      // Save the assistant response only after the done event.
      await saveMessage(activeConversationId, "assistant", fullReply);

      if (currentGenerationId !== generationIdRef.current) return;

      setMessages((previous) => {
        const updated = [...previous];

        if (updated[assistantIndex]?.role === "assistant") {
          updated[assistantIndex] = {
            ...updated[assistantIndex],
            content: fullReply,
            error: null,
          };
        }

        return updated;
      });

      // Do not retry a successfully saved answer if only the timestamp
      // update fails.
      try {
        await updateConversationTimestamp(activeConversationId);
      } catch (timestampError) {
        console.error(
          "Could not update conversation timestamp:",
          timestampError
        );
      }
    } catch (error) {
      if (currentGenerationId !== generationIdRef.current) return;
      if (error.name === "AbortError") return;

      console.error("Chat or Supabase error:", error);

      if (retryRequest) {
        setRetryData(retryRequest);
      }

      setMessages((previous) => {
        const updated = [...previous];

        if (updated[assistantIndex]?.role === "assistant") {
          updated[assistantIndex] = {
            ...updated[assistantIndex],
            error: error.message || "Unable to generate a response.",
          };
        }

        return updated;
      });
    } finally {
      if (currentGenerationId === generationIdRef.current) {
        setGenerating(false);
        abortControllerRef.current = null;
      }
    }
  }

  // ------------------------------------------------
  // STOP GENERATION
  // ------------------------------------------------

  function stopGenerating() {
    generationIdRef.current += 1;

    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    setGenerating(false);
  }

  // ------------------------------------------------
  // COPY AND SHARE
  // ------------------------------------------------


  async function copyMessage(index) {
    const messageElement = document.querySelector(
      `[data-message-index="${index}"] .markdown-content`
    );

    if (!messageElement) return;

    try {
      const clonedContent = messageElement.cloneNode(true);

      clonedContent
        .querySelectorAll(".typing-cursor, .generating-placeholder")
        .forEach((element) => element.remove());

      // Preserve rendered KaTeX equations
      clonedContent.querySelectorAll(".katex").forEach((element) => {
        element.style.fontFamily =
          "KaTeX_Main, Times New Roman, serif";
        element.style.fontSize = "1.1em";
      });

      clonedContent.querySelectorAll(".katex-display").forEach((element) => {
        element.style.display = "block";
        element.style.textAlign = "center";
        element.style.margin = "12px 0";
      });

      // Preserve heading formatting
      clonedContent.querySelectorAll("h1").forEach((element) => {
        element.style.fontSize = "22px";
        element.style.fontWeight = "700";
        element.style.margin = "16px 0 10px";
      });

      clonedContent.querySelectorAll("h2").forEach((element) => {
        element.style.fontSize = "19px";
        element.style.fontWeight = "700";
        element.style.margin = "16px 0 10px";
      });

      clonedContent.querySelectorAll("h3").forEach((element) => {
        element.style.fontSize = "17px";
        element.style.fontWeight = "700";
        element.style.margin = "14px 0 8px";
      });

      clonedContent.querySelectorAll("p").forEach((element) => {
        element.style.margin = "0 0 10px";
      });

      clonedContent.querySelectorAll("strong").forEach((element) => {
        element.style.fontWeight = "700";
      });

      clonedContent.querySelectorAll("em").forEach((element) => {
        element.style.fontStyle = "italic";
      });

      clonedContent.querySelectorAll("ul").forEach((element) => {
        element.style.listStyleType = "disc";
        element.style.paddingLeft = "25px";
        element.style.margin = "8px 0 12px";
      });

      clonedContent.querySelectorAll("ol").forEach((element) => {
        element.style.listStyleType = "decimal";
        element.style.paddingLeft = "25px";
        element.style.margin = "8px 0 12px";
      });

      clonedContent.querySelectorAll("li").forEach((element) => {
        element.style.marginBottom = "5px";
      });

      clonedContent.querySelectorAll("blockquote").forEach((element) => {
        element.style.borderLeft = "3px solid #888";
        element.style.paddingLeft = "12px";
        element.style.margin = "10px 0";
      });

      clonedContent.querySelectorAll("code").forEach((element) => {
        element.style.fontFamily = "Consolas, monospace";
      });

      clonedContent.querySelectorAll("pre").forEach((element) => {
        element.style.backgroundColor = "#f2f2f2";
        element.style.padding = "10px";
        element.style.fontFamily = "Consolas, monospace";
      });

      // Include KaTeX stylesheet rules in copied HTML
      const katexStyles = Array.from(
        document.querySelectorAll('link[rel="stylesheet"], style')
      )
        .filter((element) =>
          element.textContent.includes(".katex") ||
          element.href?.includes("katex")
        )
        .map((element) => {
          if (element.tagName === "LINK") {
            return `<link rel="stylesheet" href="${element.href}">`;
          }
          return element.outerHTML;
        })
        .join("");

      const html = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="UTF-8">
            ${katexStyles}
          </head>
          <body>
            ${clonedContent.outerHTML}
          </body>
        </html>
      `;

      const plainText = clonedContent.innerText.trim();

      if (!plainText) return;

      const htmlBlob = new Blob([html], {
        type: "text/html",
      });

      const textBlob = new Blob([plainText], {
        type: "text/plain",
      });

      const clipboardItem = new ClipboardItem({
        "text/html": htmlBlob,
        "text/plain": textBlob,
      });

      await navigator.clipboard.write([clipboardItem]);

      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 1500);
    } catch (error) {
      console.error("Rich copy failed:", error);
    }
  }

  async function copyUserMessage(index) {
    const message = messages[index];

    if (!message?.content) return;

    try {
      await navigator.clipboard.writeText(
        message.displayContent ?? message.content
      );

      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 1500);
    } catch (error) {
      console.error("Could not copy prompt:", error);
    }
  }

  async function shareUserMessage(index) {
    const message = messages[index];

    if (!message?.content) return;

    try {
      if (navigator.share) {
        await navigator.share({ text: message.content });
      } else {
        await navigator.clipboard.writeText(
          message.displayContent ?? message.content
        );

        setCopiedIndex(index);
        setTimeout(() => setCopiedIndex(null), 1500);
      }
    } catch (error) {
      if (error?.name !== "AbortError") {
        console.error("Could not share prompt:", error);
      }
    }
  }

  function editUserMessage(index) {
    if (generating) return;

    setInput(messages[index].displayContent ?? messages[index].content);
    setEditingMessageIndex(index);
    setRetryData(null);

    window.requestAnimationFrame(() => {
      document.querySelector(".input-area textarea")?.focus();
    });
  }

  function handleKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();

      if (!generating) sendMessage();
    }
  }

  // ------------------------------------------------
  // USER INTERFACE
  // ------------------------------------------------

  return (
    <div className="app">
      <style>{`
        .app {
          position: relative;
          min-height: 100vh;
        }

        /* Light appearance overrides while preserving the existing dark design. */
        :root[data-zyra-theme="light"] body {
          background: #f7f8fa;
          color: #20242b;
          color-scheme: light;
        }

        :root[data-zyra-theme="light"] .app,
        :root[data-zyra-theme="light"] .app-layout,
        :root[data-zyra-theme="light"] .chat-main,
        :root[data-zyra-theme="light"] .chat-container,
        :root[data-zyra-theme="light"] .messages {
          background: #f7f8fa !important;
          color: #20242b !important;
        }

        :root[data-zyra-theme="light"] .history-sidebar,
        :root[data-zyra-theme="light"] .topbar,
        :root[data-zyra-theme="light"] .profile-menu,
        :root[data-zyra-theme="light"] .input-area,
        :root[data-zyra-theme="light"] .message-content,
        :root[data-zyra-theme="light"] .message {
          background: #ffffff !important;
          color: #20242b !important;
          border-color: #e1e4e8 !important;
        }

        :root[data-zyra-theme="light"] .history-item,
        :root[data-zyra-theme="light"] .history-new-chat,
        :root[data-zyra-theme="light"] .profile-trigger,
        :root[data-zyra-theme="light"] button {
          color: #20242b;
        }

        :root[data-zyra-theme="light"] input,
        :root[data-zyra-theme="light"] textarea {
          color: #20242b !important;
          background: #ffffff !important;
        }

        :root[data-zyra-theme="light"] .profile-menu-email,
        :root[data-zyra-theme="light"] .profile-menu-section-label {
          color: #667085;
        }

        .app-layout {
          display: flex;
          min-height: 100vh;
          width: 100%;
        }

        .history-sidebar {
          width: 270px;
          min-width: 270px;
          display: flex;
          flex-direction: column;
          gap: 12px;
          padding: 16px 12px;
          border-right: 1px solid rgba(127,127,127,.22);
          background: var(--sidebar-bg, var(--card-bg, transparent));
          overflow: hidden;
        }

        .history-heading {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 4px 5px;
        }

        .history-heading strong {
          font-size: 14px;
        }

        .history-new-chat {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 9px;
          padding: 11px 12px;
          border: 1px solid rgba(127,127,127,.3);
          border-radius: 9px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          text-align: left;
          font-size: 14px;
        }

        .history-new-chat:hover,
        .history-item:hover {
          background: rgba(127,127,127,.12);
        }

        .history-new-chat:disabled {
          opacity: .5;
          cursor: not-allowed;
        }

        .history-list {
          display: flex;
          flex-direction: column;
          gap: 5px;
          overflow-y: auto;
          min-height: 0;
          flex: 1;
        }

        .history-item-wrapper {
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 3px;
          border-radius: 8px;
        }

        .history-item-wrapper.active {
          background: rgba(127,127,127,.12);
        }

        .history-item-row {
          display: flex;
          align-items: center;
          gap: 5px;
          min-width: 0;
        }

        .history-item {
          min-width: 0;
          flex: 1;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          text-align: left;
          font-size: 13px;
        }

        .history-item.active {
          background: rgba(127,127,127,.13);
        }

        .history-item:disabled {
          opacity: .55;
          cursor: wait;
        }

        .history-item-title {
          overflow: hidden;
          white-space: nowrap;
          text-overflow: ellipsis;
          flex: 1;
        }

        .history-action {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          width: 29px;
          height: 29px;
          padding: 0;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--muted-text, #888);
          cursor: pointer;
          font-size: 17px;
          line-height: 1;
        }

        .history-action:hover:not(:disabled) {
          background: rgba(127,127,127,.17);
          color: inherit;
        }

        .history-action.delete:hover:not(:disabled) {
          background: rgba(220,70,70,.13);
          color: #dc5555;
        }

        .history-action:disabled {
          opacity: .4;
          cursor: not-allowed;
        }

        .history-rename-form {
          display: flex;
          align-items: center;
          gap: 5px;
          padding: 2px 3px;
        }

        .history-rename-input {
          width: 100%;
          min-width: 0;
          flex: 1;
          padding: 7px 8px;
          border: 1px solid rgba(127,127,127,.4);
          border-radius: 6px;
          outline: none;
          background: var(--input-bg, transparent);
          color: inherit;
          font-size: 12px;
        }

        .history-rename-input:focus {
          border-color: #7299d8;
        }

        .history-rename-save,
        .history-rename-cancel {
          flex-shrink: 0;
          width: 27px;
          height: 27px;
          border: 0;
          border-radius: 5px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font-size: 15px;
        }

        .history-rename-save:hover {
          background: rgba(60,170,100,.15);
        }

        .history-rename-cancel:hover {
          background: rgba(127,127,127,.17);
        }

        .history-empty,
        .history-error {
          padding: 10px;
          font-size: 12px;
          color: var(--muted-text, #888);
          line-height: 1.5;
        }

        .history-error {
          color: #d65b5b;
          overflow-wrap: anywhere;
        }

        .history-toggle {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 36px;
          height: 36px;
          border: 0;
          border-radius: 8px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font-size: 20px;
        }

        .history-toggle:hover {
          background: rgba(127,127,127,.13);
        }

        .chat-main {
          display: flex;
          flex-direction: column;
          min-width: 0;
          flex: 1;
          min-height: 100vh;
        }

        .chat-main .chat-container {
          flex: 1;
          min-height: 0;
        }

        .mermaid-diagram {
          max-width: 100%;
          margin: 14px 0;
          padding: 12px;
          overflow-x: auto;
          border: 1px solid rgba(127, 127, 127, 0.22);
          border-radius: 12px;
          background: rgba(127, 127, 127, 0.045);
        }

        .mermaid-diagram svg {
          display: block;
          max-width: 100%;
          height: auto;
          margin: 0 auto;
        }

        .message-actions {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
          margin-top: 10px;
          opacity: 0.82;
        }

        .message-action-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 30px;
          height: 30px;
          padding: 5px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: var(--muted-text, #777);
          cursor: pointer;
          font-size: 20px;
          line-height: 1;
          transition: background 0.15s ease, color 0.15s ease;
        }

        .message-action-button:hover:not(:disabled) {
          background: rgba(127, 127, 127, 0.14);
          color: var(--text-color, #333);
        }

        .message-action-button:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }

        .message-action-button svg {
          width: 19px;
          height: 19px;
          fill: none;
          stroke: currentColor;
          stroke-width: 1.7;
          stroke-linecap: round;
          stroke-linejoin: round;
        }

        .editing-notice {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin: 8px 0;
          padding: 10px 12px;
          border-radius: 10px;
          background: rgba(100, 116, 139, 0.12);
          color: inherit;
          font-size: 13px;
        }

        .editing-notice button {
          flex-shrink: 0;
          border: 0;
          border-radius: 6px;
          padding: 5px 9px;
          background: transparent;
          color: inherit;
          cursor: pointer;
        }

        .editing-notice button:hover {
          background: rgba(127, 127, 127, 0.16);
        }

        .account-controls {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        .profile-menu-wrap {
          position: relative;
        }

        .profile-trigger {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 9px;
          min-height: 40px;
          padding: 3px 10px 3px 4px;
          border: 1px solid rgba(127, 127, 127, 0.28);
          border-radius: 999px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font: inherit;
        }

        .profile-trigger-name {
          max-width: 180px;
          overflow: hidden;
          font-size: 13px;
          font-weight: 600;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        @media (max-width: 600px) {
          .profile-trigger-name { display: none; }
          .account-controls { gap: 8px; }
        }

        .profile-trigger:hover,
        .profile-trigger[aria-expanded="true"] {
          background: rgba(127, 127, 127, 0.14);
        }

        .profile-avatar {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 30px;
          height: 30px;
          border-radius: 50%;
          background: #c65a19;
          color: #fff;
          font-size: 13px;
          font-weight: 600;
          text-transform: uppercase;
        }

        .profile-menu {
          position: absolute;
          z-index: 50;
          top: calc(100% + 10px);
          right: 0;
          width: min(290px, calc(100vw - 24px));
          padding: 8px;
          border: 1px solid rgba(127, 127, 127, 0.24);
          border-radius: 14px;
          background: var(--card-bg, var(--sidebar-bg, #fff));
          color: var(--text-color, inherit);
          box-shadow: 0 12px 36px rgba(0, 0, 0, 0.18);
        }

        .profile-menu-user {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 10px;
          min-width: 0;
        }

        .profile-menu-user-info {
          display: flex;
          flex-direction: column;
          min-width: 0;
          gap: 3px;
        }

        .profile-menu-name {
          overflow: hidden;
          font-size: 14px;
          font-weight: 600;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .profile-menu-email {
          overflow: hidden;
          color: var(--muted-text, #888);
          font-size: 12px;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .profile-menu-divider {
          height: 1px;
          margin: 5px 2px;
          background: rgba(127, 127, 127, 0.22);
        }

        .profile-menu-section-label {
          padding: 8px 10px 5px;
          color: var(--muted-text, #888);
          font-size: 12px;
          font-weight: 600;
        }

        .profile-theme-options {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 8px;
          padding: 5px 8px 9px;
        }

        .profile-theme-button {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 7px;
          min-height: 36px;
          padding: 7px 9px;
          border: 1px solid rgba(127, 127, 127, 0.28);
          border-radius: 8px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font: inherit;
          font-size: 12px;
        }

        .profile-theme-button[aria-pressed="true"] {
          border-color: #c65a19;
          background: rgba(198, 90, 25, 0.12);
          font-weight: 600;
        }

        .profile-menu-logout {
          display: flex;
          align-items: center;
          width: 100%;
          gap: 10px;
          padding: 10px;
          border: 0;
          border-radius: 8px;
          background: transparent;
          color: #dc4c4c;
          cursor: pointer;
          text-align: left;
          font: inherit;
          font-size: 13px;
          font-weight: 600;
        }

        .profile-menu-logout:hover {
          background: rgba(220, 76, 76, 0.12);
        }

        /* Interrupted response and retry controls. */
        .stream-error {
          margin-top: 12px;
          padding: 11px 13px;
          border: 1px solid rgba(220, 100, 80, 0.3);
          border-radius: 9px;
          background: rgba(220, 100, 80, 0.07);
        }

        .stream-error-text {
          color: #d47768;
          font-size: 13px;
          line-height: 1.5;
        }

        .retry-response-button {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          margin-top: 9px;
          padding: 7px 12px;
          border: 1px solid rgba(127, 127, 127, 0.35);
          border-radius: 7px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font-size: 13px;
        }

        .retry-response-button:hover:not(:disabled) {
          background: rgba(127, 127, 127, 0.14);
        }

        .retry-response-button:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        @media (max-width: 760px) {
          .history-sidebar {
            position: absolute;
            z-index: 20;
            top: 0;
            bottom: 0;
            left: 0;
            width: min(280px, 85vw);
            min-width: 0;
            box-shadow: 8px 0 24px rgba(0,0,0,.15);
          }

          .history-sidebar.closed {
            display: none;
          }

          .history-sidebar.open {
            display: flex;
          }

          .message-actions {
            margin-top: 7px;
          }

          .message-action-button {
            width: 28px;
            height: 28px;
          }

          .editing-notice {
            align-items: flex-start;
          }

          .account-controls {
            gap: 6px;
          }

        }

        /* =====================================================
           ZYRA APPEARANCE FIX — consistent Light and Dark themes
        ====================================================== */
        :root[data-zyra-theme="dark"] {
          color-scheme: dark;
          --zyra-page: #0b0d10;
          --zyra-surface: #13161b;
          --zyra-surface-raised: #1a1e26;
          --zyra-message: #15181e;
          --zyra-user-message: #252a34;
          --zyra-text: #edf0f5;
          --zyra-muted: #a5adba;
          --zyra-border: #303642;
          --zyra-code: #090c11;
          --zyra-control: #202631;
        }

        :root[data-zyra-theme="light"] {
          color-scheme: light;
          --zyra-page: #f5f7fa;
          --zyra-surface: #ffffff;
          --zyra-surface-raised: #f0f2f5;
          --zyra-message: #ffffff;
          --zyra-user-message: #e9eef6;
          --zyra-text: #20242b;
          --zyra-muted: #667085;
          --zyra-border: #d9dee7;
          --zyra-code: #f0f2f5;
          --zyra-control: #ffffff;
        }

        :root[data-zyra-theme] body,
        :root[data-zyra-theme] #root,
        :root[data-zyra-theme] .app,
        :root[data-zyra-theme] .app-layout,
        :root[data-zyra-theme] .chat-main,
        :root[data-zyra-theme] .chat-container {
          background: var(--zyra-page) !important;
          color: var(--zyra-text) !important;
        }

        :root[data-zyra-theme] .topbar,
        :root[data-zyra-theme] .history-sidebar,
        :root[data-zyra-theme] .controls,
        :root[data-zyra-theme] .input-area,
        :root[data-zyra-theme] .profile-menu {
          background: var(--zyra-surface) !important;
          color: var(--zyra-text) !important;
          border-color: var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .messages {
          background: transparent !important;
          color: var(--zyra-text) !important;
        }

        :root[data-zyra-theme] .message-content {
          background: var(--zyra-message) !important;
          color: var(--zyra-text) !important;
          border-color: var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .message-row.user .message-content {
          background: var(--zyra-user-message) !important;
          color: var(--zyra-text) !important;
          border-color: var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .markdown-content,
        :root[data-zyra-theme] .markdown-content p,
        :root[data-zyra-theme] .markdown-content li,
        :root[data-zyra-theme] .markdown-content td,
        :root[data-zyra-theme] .markdown-content blockquote {
          color: var(--zyra-text) !important;
        }

        :root[data-zyra-theme] .markdown-content h1,
        :root[data-zyra-theme] .markdown-content h2,
        :root[data-zyra-theme] .markdown-content h3,
        :root[data-zyra-theme] .markdown-content h4,
        :root[data-zyra-theme] .markdown-content strong,
        :root[data-zyra-theme] .markdown-content th {
          color: var(--zyra-text) !important;
        }

        :root[data-zyra-theme="light"] .markdown-content blockquote {
          background: #f1f3f6 !important;
          border-left-color: #98a2b3 !important;
        }

        :root[data-zyra-theme] .markdown-content code,
        :root[data-zyra-theme] .markdown-content pre,
        :root[data-zyra-theme] .markdown-content pre.markdown-pre {
          background: var(--zyra-code) !important;
          color: var(--zyra-text) !important;
          border-color: var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .markdown-content pre code {
          background: transparent !important;
          color: inherit !important;
        }

        :root[data-zyra-theme] .markdown-content th {
          background: var(--zyra-surface-raised) !important;
        }

        :root[data-zyra-theme] .markdown-content td,
        :root[data-zyra-theme] .markdown-content th,
        :root[data-zyra-theme] .markdown-content hr {
          border-color: var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .copy-button,
        :root[data-zyra-theme] .attach-button,
        :root[data-zyra-theme] .send-button:not(.stop-button),
        :root[data-zyra-theme] .history-item,
        :root[data-zyra-theme] .history-new-chat,
        :root[data-zyra-theme] .profile-trigger,
        :root[data-zyra-theme] .profile-theme-button {
          background: var(--zyra-control) !important;
          color: var(--zyra-text) !important;
          border: 1px solid var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .copy-button {
          opacity: 1 !important;
          color: var(--zyra-text) !important;
          fill: currentColor;
        }

        :root[data-zyra-theme] .copy-button:hover,
        :root[data-zyra-theme] .attach-button:hover,
        :root[data-zyra-theme] .history-item:hover,
        :root[data-zyra-theme] .history-new-chat:hover,
        :root[data-zyra-theme] .profile-theme-button:hover {
          background: var(--zyra-surface-raised) !important;
          color: var(--zyra-text) !important;
        }

        :root[data-zyra-theme] .profile-theme-button[aria-pressed="true"] {
          border-color: #c65a19 !important;
          background: rgba(198, 90, 25, 0.13) !important;
          color: var(--zyra-text) !important;
        }

        :root[data-zyra-theme] textarea,
        :root[data-zyra-theme] input {
          background: transparent !important;
          color: var(--zyra-text) !important;
          caret-color: var(--zyra-text);
        }

        :root[data-zyra-theme] textarea::placeholder,
        :root[data-zyra-theme] input::placeholder {
          color: var(--zyra-muted) !important;
          opacity: 1;
        }

        :root[data-zyra-theme] .message-role,
        :root[data-zyra-theme] .footer-info,
        :root[data-zyra-theme] .profile-menu-email,
        :root[data-zyra-theme] .profile-menu-section-label,
        :root[data-zyra-theme] .status {
          color: var(--zyra-muted) !important;
        }

        :root[data-zyra-theme] .profile-menu-name,
        :root[data-zyra-theme] .profile-trigger-name,
        :root[data-zyra-theme] .profile-menu-user,
        :root[data-zyra-theme] .history-sidebar,
        :root[data-zyra-theme] .history-sidebar button {
          color: var(--zyra-text);
        }

        :root[data-zyra-theme] .attachment-chip {
          background: var(--zyra-surface-raised) !important;
          color: var(--zyra-text) !important;
          border-color: var(--zyra-border) !important;
        }

        :root[data-zyra-theme] .file-reading,
        :root[data-zyra-theme] .generating-placeholder {
          color: var(--zyra-muted) !important;
        }

        :root[data-zyra-theme="light"] .brand-icon,
        :root[data-zyra-theme="light"] .message-row.user .avatar {
          background: #20242b !important;
          color: #ffffff !important;
        }

        :root[data-zyra-theme="light"] .send-button:not(:disabled):not(.stop-button) {
          background: #20242b !important;
          color: #ffffff !important;
        }

        :root[data-zyra-theme] .send-button:disabled {
          opacity: 0.45 !important;
        }

        :root[data-zyra-theme] .profile-menu-logout {
          color: #dc3545 !important;
        }

        :root[data-zyra-theme] .profile-menu-logout:hover {
          background: rgba(220, 53, 69, 0.12) !important;
        }

        :root[data-zyra-theme] .status.online {
          color: #16803b !important;
        }

        :root[data-zyra-theme="dark"] .status.online {
          color: #b8f5c2 !important;
        }

        :root[data-zyra-theme] .status.online .status-dot {
          background: #35bf65 !important;
        }

        :root[data-zyra-theme] button:focus-visible,
        :root[data-zyra-theme] textarea:focus-visible,
        :root[data-zyra-theme] input:focus-visible {
          outline: 2px solid #c65a19;
          outline-offset: 2px;
        }

      `}</style>

      <div className="app-layout">
        {sidebarOpen && (
          <aside className="history-sidebar open">
            <div className="history-heading">
              <strong>Chat History</strong>

              <button
                type="button"
                className="history-toggle"
                onClick={() => setSidebarOpen(false)}
                title="Close history"
                aria-label="Close history"
              >
                ×
              </button>
            </div>

            <button
              type="button"
              className="history-new-chat"
              onClick={startNewChat}
              disabled={historyActionLoading}
            >
              <span>＋</span>
              <span>New Chat</span>
            </button>

            {historyError && (
              <div className="history-error" role="alert">
                {historyError}
              </div>
            )}

            <div className="history-list">
              {historyLoading ? (
                <div className="history-empty">Loading conversations...</div>
              ) : conversations.length === 0 ? (
                <div className="history-empty">
                  Your saved conversations will appear here.
                </div>
              ) : (
                conversations.map((conversation) => {
                  const isRenaming =
                    renamingConversationId === conversation.id;

                  const isActive = conversation.id === conversationId;

                  return (
                    <div
                      key={conversation.id}
                      className={`history-item-wrapper ${
                        isActive ? "active" : ""
                      }`}
                    >
                      {isRenaming ? (
                        <form
                          className="history-rename-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            saveRenameConversation(conversation.id);
                          }}
                        >
                          <input
                            ref={renameInputRef}
                            className="history-rename-input"
                            type="text"
                            value={renameTitle}
                            onChange={(event) =>
                              setRenameTitle(event.target.value)
                            }
                            maxLength={100}
                            aria-label="New conversation title"
                            disabled={historyActionLoading}
                          />

                          <button
                            type="submit"
                            className="history-rename-save"
                            title="Save title"
                            aria-label="Save title"
                            disabled={historyActionLoading}
                          >
                            {historyActionLoading ? "…" : "✓"}
                          </button>

                          <button
                            type="button"
                            className="history-rename-cancel"
                            title="Cancel rename"
                            aria-label="Cancel rename"
                            onClick={cancelRenameConversation}
                            disabled={historyActionLoading}
                          >
                            ×
                          </button>
                        </form>
                      ) : (
                        <div className="history-item-row">
                          <button
                            type="button"
                            className={`history-item ${
                              isActive ? "active" : ""
                            }`}
                            onClick={() =>
                              openConversation(conversation.id)
                            }
                            disabled={
                              generating ||
                              loadingConversationId !== null ||
                              historyActionLoading ||
                              renamingConversationId !== null
                            }
                            title={conversation.title}
                          >
                            <span aria-hidden="true">◷</span>

                            <span className="history-item-title">
                              {conversation.title || "New Chat"}
                            </span>

                            {loadingConversationId === conversation.id && (
                              <span aria-label="Loading">…</span>
                            )}
                          </button>

                          <button
                            type="button"
                            className="history-action"
                            title="Rename conversation"
                            aria-label={`Rename ${
                              conversation.title || "conversation"
                            }`}
                            onClick={() =>
                              startRenameConversation(conversation)
                            }
                            disabled={
                              generating ||
                              historyActionLoading ||
                              loadingConversationId !== null
                            }
                          >
                            ✎
                          </button>

                          <button
                            type="button"
                            className="history-action delete"
                            title="Delete conversation"
                            aria-label={`Delete ${
                              conversation.title || "conversation"
                            }`}
                            onClick={() =>
                              deleteConversation(conversation.id)
                            }
                            disabled={
                              generating ||
                              historyActionLoading ||
                              loadingConversationId !== null
                            }
                          >
                            ×
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        <div className="chat-main">
          <header className="topbar">
            <div className="brand">
              <button
                type="button"
                className="history-toggle"
                onClick={() => setSidebarOpen((previous) => !previous)}
                title="Toggle chat history"
                aria-label="Toggle chat history"
              >
                ☰
              </button>

              <div className="brand-icon">A</div>

              <div>
                <h1>ASIM AI</h1>
                <span>ZYRA</span>
              </div>
            </div>

            <div className="account-controls">
              <div className={`status ${!generating ? "online" : ""}`}>
                <span className="status-dot"></span>
                {generating ? "Generating..." : "Online"}
              </div>

              <div className="profile-menu-wrap" ref={profileMenuRef}>
                <button
                  type="button"
                  className="profile-trigger"
                  onClick={() => setProfileMenuOpen((open) => !open)}
                  aria-label="Open profile menu"
                  aria-haspopup="menu"
                  aria-expanded={profileMenuOpen}
                  title={displayName}
                >
                  <span className="profile-avatar">{avatarInitial}</span>
                  <span className="profile-trigger-name">{displayName}</span>
                </button>

                {profileMenuOpen && (
                  <div className="profile-menu" role="menu">
                    <div className="profile-menu-user">
                      <span className="profile-avatar">{avatarInitial}</span>
                      <div className="profile-menu-user-info">
                        <span className="profile-menu-name">{displayName}</span>
                        <span className="profile-menu-email">
                          {user.email || "No email available"}
                        </span>
                      </div>
                    </div>

                    <div className="profile-menu-divider" />

                    <div className="profile-menu-section-label">Appearance</div>
                    <div className="profile-theme-options" role="group" aria-label="Choose appearance">
                      <button
                        type="button"
                        className="profile-theme-button"
                        aria-pressed={theme === "light"}
                        onClick={() => setTheme("light")}
                      >
                        <span aria-hidden="true">☀</span>
                        <span>Light</span>
                      </button>
                      <button
                        type="button"
                        className="profile-theme-button"
                        aria-pressed={theme === "dark"}
                        onClick={() => setTheme("dark")}
                      >
                        <span aria-hidden="true">☾</span>
                        <span>Dark</span>
                      </button>
                    </div>

                    <div className="profile-menu-divider" />

                    <button
                      type="button"
                      className="profile-menu-logout"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onLogOut();
                      }}
                    >
                      <span aria-hidden="true">⇥</span>
                      <span>Log out</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>

          <main className="chat-container">
            <section
              className="messages"
              ref={messagesRef}
              onScroll={handleMessagesScroll}
              aria-label="Chat messages"
            >
              {messages.map((message, index) => (
                <div
                  className={`message-row ${message.role}`}
                  key={message.id || `${message.role}-${index}`}
                  data-message-index={index}
                >
                  <div className="avatar">
                    {message.role === "assistant" ? "AI" : "You"}
                  </div>

                  <div className="message">
                    <div className="message-role">
                      {message.role === "assistant" ? "Zyra" : "You"}
                    </div>

                    <div className="message-content">
                      {message.role === "assistant" &&
                        !(generating && index === messages.length - 1) &&
                        message.content && (
                          <button
                            className="copy-button"
                            onClick={() => copyMessage(index)}
                            title="Copy response"
                            aria-label="Copy response"
                          >
                            {copiedIndex === index ? "✓" : "⧉"}
                          </button>
                        )}

                      <div className="markdown-content">
                        {(message.displayContent ?? message.content) ? (
                         <ReactMarkdown
                          remarkPlugins={[remarkGfm, remarkMath]}
                          rehypePlugins={[rehypeKatex]}
                          components={{
                            pre: ({ children }) => {
                              const child = Array.isArray(children)
                                ? children.find(
                                    (item) => item?.type === MermaidDiagram
                                  )
                                : children;

                              return child?.type === MermaidDiagram ? (
                                <>{child}</>
                              ) : (
                                <pre className="markdown-pre">
                                  {children}
                                </pre>
                              );
                            },

                            code: ({ className, children, ...props }) => {
                              const isMermaid = /language-mermaid/.test(
                                className || ""
                              );

                              const codeText = String(children).replace(
                                /\n$/,
                                ""
                              );

                              return isMermaid ? (
                                <MermaidDiagram chart={codeText} />
                              ) : (
                                <code className={className} {...props}>
                                  {children}
                                </code>
                              );
                            },
                          }}
                        >
                            {message.displayContent ?? message.content}
                          </ReactMarkdown>
                        ) : message.role === "assistant" ? (
                          <span className="generating-placeholder">
                            {generating ? "Generating..." : ""}
                          </span>
                        ) : null}

                        {generating &&
                          message.role === "assistant" &&
                          index === messages.length - 1 && (
                            <span className="typing-cursor">▌</span>
                          )}
                      </div>

                      {message.role === "assistant" && message.error && (
                        <div className="stream-error" role="alert">
                          <div className="stream-error-text">
                            {message.error}
                          </div>

                          {retryData?.assistantIndex === index && (
                            <button
                              type="button"
                              className="retry-response-button"
                              onClick={retryLastResponse}
                              disabled={generating}
                            >
                              ↻ Retry response
                            </button>
                          )}
                        </div>
                      )}

                      {message.role === "user" && (
                        <div
                          className="message-actions"
                          aria-label="Prompt actions"
                        >
                          <button
                            type="button"
                            className="message-action-button"
                            onClick={() => copyUserMessage(index)}
                            title="Copy prompt"
                            aria-label="Copy prompt"
                          >
                            {copiedIndex === index ? "✓" : "⧉"}
                          </button>

                          <button
                            type="button"
                            className="message-action-button"
                            onClick={() => shareUserMessage(index)}
                            title="Share prompt"
                            aria-label="Share prompt"
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
                            </svg>
                          </button>

                          <button
                            type="button"
                            className="message-action-button"
                            onClick={() => editUserMessage(index)}
                            title="Edit prompt"
                            aria-label="Edit prompt"
                            disabled={generating}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M12 20h9" />
                              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z" />
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </section>

            <section className="controls">
              {selectedFiles.length > 0 && (
                <div
                  className="attachment-list"
                  aria-label="Selected documents"
                >
                  {selectedFiles.map((file, index) => (
                    <div
                      className="attachment-chip"
                      key={`${file.name}-${index}`}
                    >
                      <span aria-hidden="true">📄</span>

                      <span className="attachment-name" title={file.name}>
                        {file.name}
                      </span>

                      <button
                        type="button"
                        onClick={() => removeSelectedFile(index)}
                        aria-label={`Remove ${file.name}`}
                        disabled={generating}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {fileError && (
                <div className="file-error" role="alert">
                  {fileError}
                </div>
              )}

              {readingFiles && (
                <div className="file-reading">Reading document(s)…</div>
              )}

              <div className="input-area">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_FILES}
                  multiple
                  hidden
                  onChange={handleFilesSelected}
                  disabled={generating || readingFiles}
                />

                <button
                  type="button"
                  className="attach-button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={generating || readingFiles}
                  title="Attach PDF, TXT, or DOCX"
                  aria-label="Attach document"
                >
                  +
                </button>

                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    generating
                      ? "AI is generating..."
                      : editingMessageIndex !== null
                        ? "Edit your message, then send it again..."
                        : "Message your AI assistant..."
                  }
                  disabled={generating}
                  rows="1"
                />

                {generating ? (
                  <button
                    className="send-button stop-button"
                    onClick={stopGenerating}
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    className="send-button"
                    onClick={sendMessage}
                    disabled={
                      (!input.trim() && selectedFiles.length === 0) ||
                      readingFiles
                    }
                  >
                    Send
                  </button>
                )}
              </div>

              {editingMessageIndex !== null && (
                <div className="editing-notice">
                  <span>
                    Editing your message — sending it will replace this prompt
                    and its following replies.
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      setEditingMessageIndex(null);
                      setInput("");
                      setSelectedFiles([]);
                      setFileError("");
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}

              <div className="footer-info">
                <span>Zyra</span>
                <span>
                  {generating
                    ? "Generating response..."
                    : "Ready to chat • Internet required"}
                </span>
              </div>
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------
// AUTHENTICATION CONTROLLER
// --------------------------------------------------


function App() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [passwordRecovery, setPasswordRecovery] = useState(false);

  useEffect(() => {
    let active = true;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      if (!active) return;

      if (event === "PASSWORD_RECOVERY") {
        setPasswordRecovery(true);
      }

      setSession(newSession);
      setAuthLoading(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;

    async function loadSession() {
      const { data, error } = await supabase.auth.getSession();

      if (!active) return;

      if (error) {
        console.error("Could not load authentication session:", error);
      }

      setSession(data?.session ?? null);
      setAuthLoading(false);
    }

    loadSession();

    return () => {
      active = false;
    };
  }, []);

  async function handleLogOut() {
    // Clear the current user's temporary chat session.
    // Saved conversations in Supabase remain untouched.
    const userId = session?.user?.id;

    if (userId) {
      sessionStorage.removeItem(`zyra-active-chat-${userId}`);
      sessionStorage.removeItem(`zyra-active-conversation-${userId}`);
    }

    const { error } = await supabase.auth.signOut();

    if (error) {
      console.error("Log out failed:", error);
      alert(error.message);
    }
  }

  if (authLoading) {
    return (
      <div className="auth-page">
        <p>Loading ZYRA AI...</p>
      </div>
    );
  }

  if (passwordRecovery) {
    return (
      <Auth
        passwordRecovery
        onPasswordUpdated={() => setPasswordRecovery(false)}
      />
    );
  }

  if (!session) {
    return <Auth />;
  }

  return <ChatApp user={session.user} onLogOut={handleLogOut} />;
}

export default App;
