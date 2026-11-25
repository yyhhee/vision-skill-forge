import { BaseEdge, useInternalNode, type EdgeProps } from "@xyflow/react";
import { routeWorkbenchMediaInput } from "../../data/authoringEdgeRouting";

/** The common input is not a result from a branch drawn above this one. */
export function AuthoringMediaInputEdge(props: EdgeProps) {
  const sourceNode = useInternalNode(props.source);
  const targetNode = useInternalNode(props.target);
  const route = routeWorkbenchMediaInput({
    source: { x: props.sourceX, y: props.sourceY },
    target: { x: props.targetX, y: props.targetY },
    sourceLeft: sourceNode?.internals.positionAbsolute.x ?? props.sourceX,
    targetLeft: targetNode?.internals.positionAbsolute.x ?? props.targetX,
  });
  return (
    <BaseEdge
      id={props.id}
      path={route.path}
      markerEnd={props.markerEnd}
      style={props.style}
      interactionWidth={props.interactionWidth ?? 14}
      label="同一画面"
      labelX={route.labelX}
      labelY={route.labelY}
      labelStyle={props.labelStyle}
      labelBgStyle={props.labelBgStyle}
      labelBgPadding={[4, 2]}
    />
  );
}
