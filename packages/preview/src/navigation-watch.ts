/**
 * Tells a preview page that was loaded on purpose from one that went somewhere on its own. A content policy cannot
 * stop a page from navigating its own frame (`location.href`, a link, a meta refresh), and that is a way to send
 * data to another site in the address. The browser will not prevent it, so the runtime notices: every document it
 * puts in the frame is announced with `expect()`, and a load nobody announced is a page that left.
 */
export class NavigationWatch {
  private expecting = false;

  /** Call right before putting a document in the frame. */
  expect(): void {
    this.expecting = true;
  }

  /** Call on every load of the frame. True when nobody asked for this one: the page navigated away itself. */
  loaded(): boolean {
    if (this.expecting) {
      this.expecting = false;
      return false;
    }
    return true;
  }
}

/** The line shown to the person (and read by the assistant) when a page left. */
export const NAVIGATED_AWAY_MESSAGE =
  "the preview page tried to navigate away from itself, which is how a page can send data to another site. It was stopped. Look for location changes, links and meta refresh in the code.";
