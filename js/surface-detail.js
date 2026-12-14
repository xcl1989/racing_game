// Screen-space height gradient projected back onto the view-space surface.
// Fade below pixel resolution so aggregate does not shimmer at grazing angles.
export const surfaceReliefGLSL = `
  vec3 surfaceRelief(vec3 n, vec3 viewPos, vec2 uv, float height, float depth, float frequency) {
    vec3 dx = dFdx(viewPos), dy = dFdy(viewPos);
    vec3 rx = cross(dy, n), ry = cross(n, dx);
    float det = dot(dx, rx);
    float footprint = max(length(dFdx(uv)), length(dFdy(uv))) * frequency;
    float fade = 1.0 - smoothstep(.15, .65, footprint);
    vec3 gradient = (rx * dFdx(height) + ry * dFdy(height)) * (sign(det) / max(abs(det), 1e-8));
    return normalize(n - gradient * depth * fade);
  }
`;
