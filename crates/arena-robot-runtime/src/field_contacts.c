/* Exact mesh contacts with wheel-local anisotropy. No actuator or controller writes.
 * Webots' built-in asymmetric contact path rejects Mesh and falls back to mu[0].
 * The generated registry gives each robot its own wheel bodies and coefficients.
 */
#include <plugins/physics.h>
#include <stdio.h>
#include <string.h>
#include "field_contacts_config.h"

static pthread_mutex_t mutex;
static dGeomID field;
static dBodyID wheels[WHEEL_COUNT];
static int ready;

static int contains(dGeomID parent, dGeomID geom) {
  if (parent == geom) return 1;
  if (!parent || !dGeomIsSpace(parent)) return 0;
  for (int i = 0; i < dSpaceGetNumGeoms((dSpaceID)parent); ++i)
    if (contains(dSpaceGetGeom((dSpaceID)parent, i), geom)) return 1;
  return 0;
}

void webots_physics_init(void) {
  pthread_mutex_init(&mutex, NULL);
  field = dWebotsGetGeomFromDEF("ARENA_FIELD");
  int count = 0;
  for (int i = 0; i < WHEEL_COUNT; ++i) {
    wheels[i] = dWebotsGetBodyFromDEF(wheel_config[i].def);
    if (wheels[i]) ++count;
  }
  ready = field && count == WHEEL_COUNT;
  FILE *status = fopen("status.tmp", "w");
  if (status) {
    fprintf(status, "{\"ready\":%s,\"wheels\":%d,\"expected\":%d}\n", ready ? "true" : "false", count, WHEEL_COUNT);
    fclose(status);
    rename("status.tmp", "status.json");
  }
  dWebotsConsolePrintf("[field-contacts] ready=%d wheels=%d/%d\n", ready, count, WHEEL_COUNT);
}

/* Cylinder's first friction direction is its axle (Z), except on end caps (X).
 * Project into the contact plane so the same model also works on mesh slopes.
 */
static void direction(const dReal *rotation, const dReal *normal, dReal *result) {
  dReal local[3];
  for (int i = 0; i < 3; ++i)
    local[i] = rotation[i]*normal[0] + rotation[4+i]*normal[1] + rotation[8+i]*normal[2];
  int col = fabs(local[2]) > fabs(local[0]) && fabs(local[2]) > fabs(local[1]) ? 0 : 2;
  dReal dot = rotation[col]*normal[0] + rotation[4+col]*normal[1] + rotation[8+col]*normal[2];
  dReal length = 0;
  for (int i = 0; i < 3; ++i) {
    result[i] = rotation[4*i+col] - dot*normal[i];
    length += result[i]*result[i];
  }
  length = sqrt(length);
  if (length < 1e-12) { result[0] = 1; result[1] = result[2] = 0; return; }
  for (int i = 0; i < 3; ++i) result[i] /= length;
}

int webots_physics_collide(dGeomID g1, dGeomID g2) {
  if (!ready) return 0;
  dGeomID wheel = NULL;
  if (contains(field, g1)) wheel = g2;
  else if (contains(field, g2)) wheel = g1;
  if (!wheel || dGeomGetClass(wheel) != dCylinderClass) return 0;
  dBodyID body = dGeomGetBody(wheel);
  int index;
  for (index = 0; index < WHEEL_COUNT && wheels[index] != body; ++index) {}
  if (index == WHEEL_COUNT) return 0;
  dContact contacts[16];
  memset(contacts, 0, sizeof(contacts));
  int count = dCollide(g1, g2, 16, &contacts[0].geom, sizeof(dContact));
  const WheelConfig *config = &wheel_config[index];
  dJointGroupID group = dWebotsGetContactJointGroup();
  for (int i = 0; i < count; ++i) {
    dContact *c = &contacts[i];
    c->surface.mode = dContactFDir1 | dContactMu2 | dContactApprox1 | dContactSoftCFM | dContactSoftERP;
    if (config->rolling > 0) c->surface.mode |= dContactRolling;
    /* The first tangent follows the wheel axle. Resist wheel rolling without
       adding resistance around the lateral or vertical axes. */
    c->surface.rho = config->rolling; c->surface.rho2 = 0; c->surface.rhoN = 0;
    c->surface.mu = config->mu1; c->surface.mu2 = config->mu2;
    c->surface.slip1 = config->slip1; c->surface.slip2 = config->slip2;
    if (config->slip1) c->surface.mode |= dContactSlip1;
    if (config->slip2) c->surface.mode |= dContactSlip2;
    c->surface.soft_cfm = .0001; c->surface.soft_erp = .2;
    direction(dGeomGetRotation(wheel), c->geom.normal, c->fdir1);
    if (config->roller_angle != 0) {
      /* A mecanum roller's free tangent is angled from the wheel axle.
         Always orient the plane normal toward the wheel center: ODE may
         reverse contact normals when g1/g2 are exchanged. */
      const dReal *center = dGeomGetPosition(wheel);
      dReal sign = 0;
      for (int k = 0; k < 3; ++k)
        sign += c->geom.normal[k] * (center[k] - c->geom.pos[k]);
      dReal n[3], tangent[3];
      for (int k = 0; k < 3; ++k) n[k] = (sign < 0 ? -1 : 1) * c->geom.normal[k];
      tangent[0] = n[1]*c->fdir1[2] - n[2]*c->fdir1[1];
      tangent[1] = n[2]*c->fdir1[0] - n[0]*c->fdir1[2];
      tangent[2] = n[0]*c->fdir1[1] - n[1]*c->fdir1[0];
      double cosine = cos(config->roller_angle), sine = sin(config->roller_angle);
      for (int k = 0; k < 3; ++k) c->fdir1[k] = cosine*c->fdir1[k] + sine*tangent[k];
      /* ODE rolling resistance uses the contact basis. Project the axle
         coefficient onto both basis axes for the angled roller model. */
      c->surface.rho = config->rolling * cosine * cosine;
      c->surface.rho2 = config->rolling * sine * sine;
    }
    pthread_mutex_lock(&mutex);
    dJointAttach(dJointCreateContact(dBodyGetWorld(body), group, c), dGeomGetBody(g1), dGeomGetBody(g2));
    pthread_mutex_unlock(&mutex);
  }
  return 1;
}

void webots_physics_step(void) {}
void webots_physics_cleanup(void) { ready = 0; pthread_mutex_destroy(&mutex); }
