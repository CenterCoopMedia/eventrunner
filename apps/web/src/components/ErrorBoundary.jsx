// Render failures stay inside the page or form that failed. A navigation
// retries a failed subtree without remounting healthy pages and steppers.
import { Component, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { chunkRecoveryFailureMessage, isChunkLoadError, recoverChunk } from '../lib/chunkReload.js';
import { isClientErrorReportingEnabled, loadClientErrorReport } from '../lib/errorReporting.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { pageAlertClass, primaryActionClass } from './controlClasses.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { readSavedPublicBuild, reloadPublicPageFromNetwork } from '../lib/savedPublicBuild.js';
import './ErrorBoundary.css';

// `lang` goes on each message: outside the public language provider (the site
// root and the admin) the words are English on a page that may be Spanish.
const chunkLoadExplanation = (text) => text('A page file did not load. Check your connection and reload.', 'No se cargó un archivo de la página. Comprueba tu conexión y recarga.');

// Dynamic imports in effects and event handlers fail outside React's boundary.
export function AsyncChunkRecovery() {
  const { text, language } = usePublicLanguage();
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
    <div role="alert" lang={language} className={pageAlertClass}>
      <p>{chunkLoadExplanation(text)}</p>
      <button type="button" onClick={reloadPublicPageFromNetwork} className={primaryActionClass}>{text('Reload the page', 'Recargar la página')}</button>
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
      void loadClientErrorReport().then((sender) => sender?.reportClientError({
        message: recoveryFailure || error?.message || String(error),
        // The original chunk error text can match the benign telemetry filter.
        stack: !recoveryFailure && typeof error?.stack === 'string' ? error.stack : null,
        url: globalThis.location?.href ?? null,
        userAgent: globalThis.navigator?.userAgent ?? null,
        context: { source: 'react-boundary', componentStack: info.componentStack },
      }));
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
    const { appearance = 'public', text, language, title = text('This page could not be shown', 'No se pudo mostrar esta página'), description } = this.props;
    const admin = appearance === 'admin';
    const inline = appearance === 'inline';
    const Heading = inline ? 'strong' : 'h1';
    const savedChunk = this.state.chunk && readSavedPublicBuild();
    const explanation = this.state.chunk
      ? chunkLoadExplanation(text)
      : description || text('Reload the page to try again.', 'Recarga la página para intentarlo de nuevo.');
    return (
      <div role="alert" lang={language} className={inline
        ? 'stage error-boundary--inline'
        : admin ? 'admin-room error-boundary error-boundary--admin' : 'error-boundary'}>
        <Heading className="error-boundary__title">{title}{inline ? '.' : null}</Heading>{' '}
        <p className="error-boundary__description">
          {explanation}
        </p>
        {savedChunk && <a href={import.meta.env.BASE_URL} className={primaryActionClass}>{text('Open saved home', 'Abrir el inicio guardado')}</a>}
        <button type="button" onClick={savedChunk
          ? reloadPublicPageFromNetwork
          : this.state.chunk ? this.reloadChunk : this.reload}
          className={`error-boundary__reload ${admin ? '' : primaryActionClass}`}>
          {savedChunk ? text('Reload after connecting', 'Recargar con conexión') : text('Reload the page', 'Recargar la página')}
        </button>
      </div>
    );
  }
}

export default function ErrorBoundary(props) {
  const location = useLocation();
  const { text, language } = usePublicLanguage();
  return <RenderErrorBoundary {...props} text={text} language={language} resetKey={location.key} />;
}
