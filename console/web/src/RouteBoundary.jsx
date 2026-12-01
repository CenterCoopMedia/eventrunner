import { Component, lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import LoadingState from './LoadingState.jsx';
import PageHeading from './PageHeading.jsx';

/** Cached routes finish before this appears; longer imports reuse the loading state. */
function RouteLoading() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return visible ? <LoadingState>Loading the page.</LoadingState> : null;
}

/** Each page has a new boundary; setup step URLs keep the same page instance. */
export function lazyPage(load) {
  const Page = lazy(load);
  function ReadyPage() {
    useLayoutEffect(() => {
      const main = document.querySelector('main');
      if (main && document.activeElement === main) main.querySelector('h1')?.focus();
    }, []);
    return <Page />;
  }
  return function LazyPage() {
    return <Suspense fallback={<RouteLoading />}><ReadyPage /></Suspense>;
  };
}

/**
 * A render error or a missing deployment chunk keeps the shell. Try again
 * renders the page again without a page load (enough for a passing fault);
 * Reload page fetches a fresh copy (needed for a missing chunk, which the
 * lazy import remembers).
 */
export default class RouteBoundary extends Component {
  state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps({ resetKey }, state) {
    return state.resetKey === resetKey ? null : { failed: false, resetKey };
  }

  // The pressed control leaves with the message, so focus waits on the main
  // region, from which a lazy page moves it to its heading.
  retry = () => {
    document.querySelector('main')?.focus();
    this.setState({ failed: false });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="panel narrow" aria-labelledby="route-error-title">
        <PageHeading id="route-error-title" tabIndex={-1}>This page did not load</PageHeading>
        <p role="alert">Try again. If the page still does not load, reload it.</p>
        <div className="step-actions">
          <button type="button" className="button primary" onClick={this.retry}>Try again</button>
          <button type="button" className="button" onClick={() => window.location.reload()}>Reload page</button>
        </div>
      </section>
    );
  }
}
