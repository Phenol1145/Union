import { CompanionEvent, CompanionEventType } from './types';

export type EventListener = (event: CompanionEvent) => void;

export class CompanionEventBus {
  private listeners: Set<EventListener> = new Set();
  private recentEvents: CompanionEvent[] = [];
  private maxEvents: number;
  private debounceTimers: Map<string, NodeJS.Timeout> = new Map();
  private eventCounter: number = 0;

  constructor(maxEvents: number = 30) {
    this.maxEvents = maxEvents;
  }

  public setMaxEvents(max: number): void {
    this.maxEvents = Math.max(5, max);
    if (this.recentEvents.length > this.maxEvents) {
      this.recentEvents = this.recentEvents.slice(-this.maxEvents);
    }
  }

  public emit(type: CompanionEventType, description: string, details?: Record<string, unknown>): CompanionEvent {
    this.eventCounter += 1;
    const event: CompanionEvent = {
      id: `evt_${Date.now()}_${this.eventCounter}`,
      type,
      timestamp: Date.now(),
      description,
      details,
    };

    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxEvents) {
      this.recentEvents.shift();
    }

    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error('[UniMCP] Error in event listener:', err);
      }
    }

    return event;
  }

  public emitDebounced(
    key: string,
    delayMs: number,
    type: CompanionEventType,
    description: string,
    details?: Record<string, unknown>
  ): void {
    const existing = this.debounceTimers.get(key);
    if (existing) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      this.emit(type, description, details);
    }, delayMs);

    this.debounceTimers.set(key, timer);
  }

  public subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getRecentEvents(limit?: number): CompanionEvent[] {
    if (typeof limit === 'number' && limit > 0) {
      return this.recentEvents.slice(-limit);
    }
    return [...this.recentEvents];
  }

  public clear(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.recentEvents = [];
    this.listeners.clear();
  }
}
