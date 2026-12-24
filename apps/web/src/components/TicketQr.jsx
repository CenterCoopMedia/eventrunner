import { encode } from 'uqr';

/**
 * The ticket code as a picture for the door's reader. It holds the code and nothing
 * else, as staff would type it. A reader needs dark on light with a free edge of
 * four modules, so it is black on white in both modes and carries its own edge.
 */
export default function TicketQr({ code }) {
  const { data, size } = encode(code, { ecc: 'M', border: 4 });
  const dark = data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('');
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="ticket-qr">
      <path fill="white" d={`M0 0h${size}v${size}H0z`} />
      <path fill="black" d={dark} />
    </svg>
  );
}
