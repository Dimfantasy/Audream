/**
 * The last resort above the whole app: a component that throws while rendering
 * would otherwise leave React with nothing to paint, and the window would sit
 * there as a black rectangle saying nothing at all — which is how a fresh
 * install looked when two "pick the default model" effects undid each other.
 * Catching it here turns that into a sentence, the error, and a reload.
 *
 * Deliberately not a route-level boundary: routes are lazy and a failed import
 * has its own handling. This one exists for render-time crashes anywhere.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

type Props = { children: ReactNode };

type State = { error: Error | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // The console is the only record: the server log says nothing about a
    // render, and a bug report needs the component stack.
    console.error("界面渲染出错", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="bg-background text-foreground flex h-dvh items-center justify-center p-6">
        <div className="w-full max-w-lg space-y-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold">界面出错了</p>
            <p className="text-muted-foreground text-xs leading-relaxed">
              这一屏没能画出来。服务端不受影响：已经在跑的任务会继续跑完，生成的音频也都还在。
            </p>
          </div>
          <pre className="bg-field border-border max-h-52 overflow-auto rounded-lg border p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap">
            {error.message}
          </pre>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => window.location.reload()}>
              重新载入
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(`${error.message}\n\n${error.stack ?? ""}`);
              }}
            >
              复制详情
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
