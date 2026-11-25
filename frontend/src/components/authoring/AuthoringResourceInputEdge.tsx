import { BaseEdge, useInternalNode, useReactFlow, type EdgeProps } from "@xyflow/react";
import { routeWorkbenchResourceInput } from "../../data/authoringEdgeRouting";

/** An actual scene-reference edge, kept separate from result and ordering wires. */
export function AuthoringResourceInputEdge(props: EdgeProps) {
  const source = useInternalNode(props.source);
  const target = useInternalNode(props.target);
  const { getNodes } = useReactFlow();
  const nodes = getNodes();
  const sourceTop = source?.internals.positionAbsolute.y ?? props.sourceY;
  const sourceRowBottom = Math.max(props.sourceY, ...nodes
    .filter((node) => Math.abs(node.position.y - sourceTop) < 1)
    .map((node) => node.position.y + (node.measured?.height ?? node.height ?? 0)));
  const sourceLeft = source?.internals.positionAbsolute.x ?? props.sourceX;
  const targetLeft = target?.internals.positionAbsolute.x ?? props.targetX;
  const route = routeWorkbenchResourceInput({
    source: { x: props.sourceX, y: props.sourceY }, target: { x: props.targetX, y: props.targetY },
    sourceLeft, targetLeft, sourceRowBottom,
    leftmost: Math.min(sourceLeft, targetLeft, ...nodes.map((node) => node.position.x)),
  });
  return <BaseEdge id={props.id} path={route.path} markerEnd={props.markerEnd}
    style={props.style} interactionWidth={props.interactionWidth ?? 14}
    label={props.label} labelX={route.labelX} labelY={route.labelY}
    labelStyle={props.labelStyle} labelBgStyle={props.labelBgStyle} labelBgPadding={[4, 2]} />;
}
