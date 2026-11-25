import { BaseEdge, useInternalNode, type EdgeProps } from "@xyflow/react";
import {
  roundedOrthogonalPath,
  workbenchRailX,
  workbenchResultLaneOffset,
} from "../../data/authoringEdgeRouting";

/**
 * Editable data-source edges start at the actual nested output handle. The
 * small first elbow sits below its output row; the long rail stays outside
 * both enclosing cards, so an edge cannot disappear beneath a branch card and
 * look as though it originates at the branch aggregate instead.
 */
export function AuthoringConnectionEdge(props: EdgeProps) {
  const sourceNode = useInternalNode(props.source);
  const targetNode = useInternalNode(props.target);
  const sourceLeft = sourceNode?.internals.positionAbsolute.x ?? props.sourceX;
  const targetLeft = targetNode?.internals.positionAbsolute.x ?? props.targetX;
  const lane =
    typeof props.data?.routeLane === "number" ? props.data.routeLane : 0;
  const lanes =
    typeof props.data?.routeLanes === "number" ? props.data.routeLanes : 1;
  const offset = workbenchResultLaneOffset(lane, lanes);
  const railX = workbenchRailX("result", sourceLeft, targetLeft) + offset;
  const elbowX = props.sourceX + 12 + offset / 2;
  const elbowY = props.sourceY + 12 + offset / 2;
  const path = roundedOrthogonalPath([
    { x: props.sourceX, y: props.sourceY },
    { x: elbowX, y: props.sourceY },
    { x: elbowX, y: elbowY },
    { x: railX, y: elbowY },
    { x: railX, y: props.targetY },
    { x: props.targetX, y: props.targetY },
  ]);
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd}
        style={props.style}
        interactionWidth={props.interactionWidth ?? 14}
        label={undefined}
        labelX={railX}
        labelY={(elbowY + props.targetY) / 2}
        labelStyle={props.labelStyle}
        labelShowBg={props.labelShowBg}
        labelBgStyle={props.labelBgStyle}
        labelBgPadding={props.labelBgPadding}
        labelBgBorderRadius={props.labelBgBorderRadius}
      />
      {props.data?.traceActive === true && (
        <g
          className="aw-trace-endpoints"
          pointerEvents="none"
          aria-hidden="true"
        >
          <circle
            cx={props.sourceX}
            cy={props.sourceY}
            r={7}
            className="aw-trace-source-dot"
          />
          <circle
            cx={props.targetX}
            cy={props.targetY}
            r={7}
            className="aw-trace-target-dot"
          />
        </g>
      )}
    </>
  );
}
