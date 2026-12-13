// Render failures stay inside the page or form that failed. A navigation
// retries a failed subtree without remounting healthy pages and steppers.
import { Component, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { chunkRecoveryFailureMessage, isChunkLoadError, recoverChunk } from '../lib/chunkReload.js';
import { isClientErrorReportingEnabled } from '../lib/errorReporting.js';
import { pageAlertClass, primaryActionClass } from './controlClasses.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { readSavedPublicBuild, reloadPublicPageFromNetwork } from '../lib/savedPublicBuild.js';
import './ErrorBoundary.css';

const chunkLoadExplanation = 'A page file did not load. Check your connection and reload.';

// Dynamic imports in effects and event handlers fail outside React's boundary.
export function AsyncChunkRecovery() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const onRejection = ({ reason }) => {
      if (!isChunkLoadError(reason)) return;
      // The control appears once recovery has decided. It stays if a reload
      // is cancelled (Stay on an unsaved-changes prompt).
      void recoverChunk().then(() => setFailed(true));
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  if (!failed) return null;
  return (
    <div role="alert" className={pageAlertClass}>
      <p>{chunkLoadExplanation}</p>
      <button type="button" onClick={reloadPublicPageFromNetwork} className={primaryActionClass}>Reload the page</button>
    </div>
  );
}

class RenderErrorBoundary extends Component {
  state = { failed: false, chunk: false, resetKey: this.props.resetKey };

  static getDerivedStateFromProps(props, state) {
    return props.resetKey === state.resetKey
      ? null
      : { failed: false, chunk: false, resetKey: props.resetKey };
  }

  static getDerivedStateFromError(error) {
    return { failed: true, chunk: isChunkLoadError(error) };
  }

  async componentDidCatch(error, info) {
    this.props.onFailure?.();
    const chunk = isChunkLoadError(error, info?.componentStack);
    if (chunk) {
      // Chrome and Firefox lazy-module errors are known only with the stack.
      if (!this.state.chunk) this.setState({ chunk: true });
      if (await recoverChunk({ reload: this.reloadChunk })) return;
    }
    if (!IS_DEMO && isClientErrorReportingEnabled()) {
      const recoveryFailure = chunk ? chunkRecoveryFailureMessage(error) : null;
      // The sender loads with the first report (lib/errorReporting.js). A
      // failed load drops this report; the fallback below still shows.
      import('../lib/clientErrorReport.js').then(({ reportClientError }) => reportClientError({
        message: recoveryFailure || error?.message || String(error),
        // The original chunk error text can match the benign telemetry filter.
        stack: !recoveryFailure && typeof error?.stack === 'string' ? error.stack : null,
        url: globalThis.location?.href ?? null,
        userAgent: globalThis.navigator?.userAgent ?? null,
        context: { source: 'react-boundary', componentStack: info.componentStack },
      }), () => {});
    }
  }

  reload = () => {
    (this.props.reload || (() => globalThis.location.reload()))();
  };

  // A chunk failure needs the current shell. Any other failure keeps a saved
  // offline page reachable through the plain reload above.
  reloadChunk = () => {
    (this.props.reload || reloadPublicPageFromNetwork)();
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const { appearance = 'public', title = 'This page could not be shown', description } = this.props;
    const admin = appearance === 'admin';
    const inline = appearance === 'inline';
    const Heading = inline ? 'strong' : 'h1';
    const savedChunk = this.state.chunk && readSavedPublicBuild();
    const explanation = this.state.chunk
      ? chunkLoadExplanation
      : description || 'Reload the page to try again.';
    return (
      <div role="alert" className={inline
        ? 'stage error-boundary--inline'
        : admin ? 'admin-room error-boundary error-boundary--admin' : 'error-boundary'}>
        <Heading className="error-boundary__title">{title}{inline ? '.' : null}</Heading>{' '}
        <p className="error-boundary__description">
          {explanation}
        </p>
        {savedChunk && <a href={import.meta.env.BASE_URL} className={primaryActionClass}>Open saved home</a>}
        <button type="button" onClick={savedChunk
          ? reloadPublicPageFromNetwork
          : this.state.chunk ? this.reloadChunk : this.reload}
          className={`error-boundary__reload ${admin ? '' : primaryActionClass}`}>
          {savedChunk ? 'Reload after connecting' : 'Reload the page'}
        </button>
      </div>
    );
  }
}

export default function ErrorBoundary(props) {
  const location = useLocation();
  return <RenderErrorBoundary {...props} resetKey={location.key} />;
}
