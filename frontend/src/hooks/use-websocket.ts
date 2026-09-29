import { useEffect, useRef, useState } from 'react';

type WSMessage = {
  type: 'live_feed' | 'sensors' | 'active_alerts';
  data: any;
};

export function useWebSocket() {
  const [messages, setMessages] = useState<WSMessage[]>([]);
  const ws = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token    = localStorage.getItem('auth_token') ?? '';
      const url      = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;

      ws.current = new WebSocket(url);

      ws.current.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data) as WSMessage;
          setMessages(prev => [...prev.slice(-49), parsed]);
        } catch (e) {
          console.error("Failed to parse WS message", e);
        }
      };

      ws.current.onclose = () => {
        reconnectTimer.current = setTimeout(connect, 3000);
      };

      ws.current.onerror = () => {
        // onerror fires before onclose — close the socket so onclose triggers reconnect
        ws.current?.close();
      };
    };

    connect();

    return () => {
      clearTimeout(reconnectTimer.current);
      if (ws.current) {
        ws.current.onclose = null;
        ws.current.close();
      }
    };
  }, []);

  return messages;
}
