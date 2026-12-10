import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message,
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error boundary isolates console rendering failures without crashing the page
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="banner crash tone-critical" role="alert">
          <strong>The console could not render</strong>
          <p>{this.state.message}</p>
        </div>
      );
    }

    return this.props.children;
  }
}
