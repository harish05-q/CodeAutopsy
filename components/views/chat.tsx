"use client";

import { FormEvent, useState, useRef, useEffect } from "react";
import { ArrowUp, Bot, FileCode2, MessageCircle, UserRound } from "lucide-react";
import { AnalysisRequestError, requestIndexStatus, sendChatMessage, type ChatSource, type IndexStatus } from "../api-client";
import { MarkdownRenderer } from "../markdown-renderer";

type Message = { role: "user" | "assistant"; text: string; sources?: ChatSource[] };

const prompts = [
  "How does authentication work?",
  "What should I read first?",
  "Which modules connect the most parts of this repository?",
  "Explain the project execution flow"
];

interface ChatProps {
  repoId: string;
  runId: string | null;
}

export function Chat({ repoId, runId }: ChatProps) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([
    { 
      role: "assistant", 
      text: "Ask how something works, where it is defined, or what files to read first."
    },
  ]);
  const [thinking, setThinking] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [indexError, setIndexError] = useState("");
  const [semanticDisabled, setSemanticDisabled] = useState(false);
  const [requestingIndex, setRequestingIndex] = useState(false);
  const [statusAttempt, setStatusAttempt] = useState(0);

  useEffect(() => {
    if (!runId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const check = async () => {
      try {
        const result = await requestIndexStatus(runId);
        if (!active) return;
        setIndexStatus(result);
        if (result.status === "queued" || result.status === "indexing") {
          timer = setTimeout(check, 2500);
        }
      } catch (err) {
        if (active) {
          setSemanticDisabled(err instanceof AnalysisRequestError && err.status === 503 && err.message.includes("disabled on this server"));
          setIndexError(err instanceof Error ? err.message : "Could not check semantic indexing status.");
        }
      }
    };
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [runId, statusAttempt]);

  const buildIndex = async () => {
    if (!runId) return;
    setIndexError("");
    setRequestingIndex(true);
    try {
      setIndexStatus(await requestIndexStatus(runId, "POST"));
      setStatusAttempt((attempt) => attempt + 1);
    } catch (err) {
      setIndexError(err instanceof Error ? err.message : "Could not start semantic indexing.");
    } finally {
      setRequestingIndex(false);
    }
  };
  
  // Reference for auto-scrolling chat history
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, thinking]);

  // Clean conversation on repo switch
  useEffect(() => {
    setConversationId(null);
    setMessages([
      { 
        role: "assistant", 
        text: "Ask how something works, where it is defined, or what files to read first."
      }
    ]);
  }, [repoId]);

  const send = async (question: string) => {
    if (!question.trim() || thinking) return;
    
    // Add user message
    setMessages((items) => [...items, { role: "user", text: question }]);
    setInput("");
    setThinking(true);

    try {
      const response = await sendChatMessage(repoId, question, conversationId, runId);
      
      // Update session conversation ID
      if (response.conversation_id) {
        setConversationId(response.conversation_id);
      }

      setMessages((items) => [
        ...items, 
        { 
          role: "assistant", 
          text: response.answer, 
          sources: response.sources 
        }
      ]);
    } catch (err: any) {
      setMessages((items) => [
        ...items, 
        { 
          role: "assistant", 
          text: "I encountered an error trying to search the codebase. Please make sure the backend is active." 
        }
      ]);
    } finally {
      setThinking(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(input);
  };

  if (runId && indexStatus?.status !== "ready") {
    const building = requestingIndex || indexStatus?.status === "queued" || indexStatus?.status === "indexing";
    if (semanticDisabled) {
      return (
        <section>
          <header className="report-heading"><div><h1>Repository chat</h1></div></header>
          <div className="chat-offline" role="status"><MessageCircle size={26}/><h2>Semantic search is offline</h2><p>{indexError}</p><small>Dependency maps, architecture and static reports are available from the report navigation.</small></div>
        </section>
      );
    }
    return (
      <section>
        <header className="report-heading"><div><h1>Repository chat</h1></div></header>
        <div className="card report-block max-w-xl">
        <p className="mt-3 text-sm leading-6">
          Build a semantic index for this analysis to search the repository and ask questions about its code.
        </p>
        {!building && !indexStatus && !indexError && <p role="status" className="mt-4 text-sm">Checking semantic availability.</p>}
        {building && <p role="status" className="mt-4 text-sm">Building the semantic index…</p>}
        {(indexError || indexStatus?.message) && (
          <p role="alert" className="mt-4 text-sm text-ember">{indexError || indexStatus?.message}</p>
        )}
        {indexError ? (
          <button type="button" onClick={() => {
            setIndexError("");
            setStatusAttempt((attempt) => attempt + 1);
          }} className="mt-4 rounded-xl border border-ink/20 px-4 py-2 text-sm font-bold">
            Check status
          </button>
        ) : !building && indexStatus && (
          <button type="button" onClick={buildIndex} className="mt-4 rounded-xl bg-ember px-4 py-2 text-sm font-bold text-white">
            {indexStatus.status === "failed" ? "Retry indexing" : "Build semantic index"}
          </button>
        )}
        </div>
      </section>
    );
  }

  return (
    <section className="chat-room">
      <header className="report-heading">
        <div><h1>Repository chat</h1><p>Ask about the code and explore answers with citations to source files.</p></div>
      </header>

      <div className="card chat-layout">
        <div className="flex min-h-[600px] flex-col border-b border-ink/10 lg:border-b-0 lg:border-r">
          <div role="log" aria-label="Conversation" className="flex-1 space-y-6 overflow-y-auto p-4 sm:p-6 max-h-[500px]">
            {messages.map((message, index) => (
              <div key={index} className={`flex gap-3 ${message.role === "user" ? "justify-end" : ""}`}>
                {message.role === "assistant" && (
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-acid shadow-[2px_2px_0_#20241f]"><Bot size={17} /></span>
                )}
                <div className={`max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-6 whitespace-pre-line ${message.role === "user" ? "rounded-br-sm bg-ink text-paper" : "rounded-tl-sm border border-ink/10 bg-white/55 text-ink/70"}`}>
                  {message.role === "assistant" ? (
                    <MarkdownRenderer content={message.text} />
                  ) : (
                    message.text
                  )}
                  {message.role === "assistant" && message.sources && message.sources.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-ink/10 pt-3">
                      {message.sources.map((source, sIdx) => (
                        <span
                          key={sIdx}
                          className="flex items-center gap-1.5 rounded-lg bg-paper px-2 py-1 font-mono text-[9px] font-bold text-ink"
                          title={`Relevance: ${Math.round(source.relevance_score * 100)}%`}
                        >
                          <FileCode2 size={11} />
                          {source.file_path.split("/").pop()}:{source.line_interval[0]}–{source.line_interval[1]}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {message.role === "user" && (
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-mint"><UserRound size={17} /></span>
                )}
              </div>
            ))}
            {thinking && (
              <div className="flex gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-acid"><Bot size={17} /></span>
                <div className="flex items-center gap-1 rounded-2xl rounded-tl-sm border border-ink/10 bg-white/55 px-4 py-3">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink/45" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink/45 [animation-delay:120ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink/45 [animation-delay:240ms]" />
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          <div className="border-t border-ink/10 bg-[#eee9dc]/70 p-3 sm:p-4 mt-auto">
            <form onSubmit={submit} className="flex items-end gap-2 rounded-2xl border border-ink/20 bg-white p-2 shadow-sm focus-within:border-ink">
              <textarea 
                value={input} 
                onChange={(e) => setInput(e.target.value)} 
                onKeyDown={(e) => { 
                  if (e.key === "Enter" && !e.shiftKey) { 
                    e.preventDefault(); 
                    send(input); 
                  } 
                }} 
                rows={1}
                aria-label="Ask about this repository" 
                className="max-h-28 min-h-10 flex-1 resize-none bg-transparent py-2.5 text-sm outline-none placeholder:text-ink/30" 
                placeholder="Ask about architecture, files, or behavior…" 
              />
              <button 
                type="submit"
                disabled={!input.trim() || thinking}
                aria-label="Send question" 
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ember text-white transition hover:-translate-y-0.5 disabled:opacity-30"
              >
                <ArrowUp size={17} />
              </button>
            </form>
            <p className="mt-2 text-center text-[9px] text-ink/35">Grounded in repository source · Answers may be approximate</p>
          </div>
        </div>

        <aside className="chat-index"><h2>Explore the source</h2><p>Start a question about this revision.</p>
          {prompts.map(prompt=><button key={prompt} disabled={thinking} onClick={()=>send(prompt)}><MessageCircle size={15}/>{prompt}</button>)}
          <dl><dt>Index status</dt><dd>{indexStatus?.status || "Unknown"}</dd></dl>
        </aside>
      </div>
    </section>
  );
}
