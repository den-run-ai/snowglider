/**
 * Browser Tree Collision Tests for SnowGlider
 * 
 * These tests specifically focus on the tree collision detection issues
 * that have been identified in the git history.
 * 
 * Run with: open index.html?test=trees
 *
 * Phase 2 (issue #84): converted to an ES module — imports the Snow (`Utils`)
 * namespace from src/snow.js instead of the window.Utils bridge; loaded via
 * `<script type="module">`. Still publishes window.runTreeTests for the runner.
 */
import { stepAtTree } from './helpers/tree-step.mjs';
import { Snow as Utils } from '../src/snow.js';

(function() {
  // Only run if ?test=trees is in the URL and not running through the unified test runner
  if (window.location.search.includes('test=trees') && !window.location.search.includes('unified=true') && !window._unifiedTestRunnerActive) {
    if (document.readyState === 'complete') {
      setTimeout(runTreeTests, 500);
    } else {
      window.addEventListener('load', function() {
        // Give the game a moment to fully initialize
        setTimeout(runTreeTests, 500);
      });
    }
  }
  
  // Expose the test runner for the unified test system
  window.runTreeTests = runTreeTests;
  
  function runTreeTests() {
    console.log('=== STARTING SNOWGLIDER TREE COLLISION TESTS ===');
    
    // Create or use test results container
    let resultsDiv;
    if (window._unifiedTestResults) {
      resultsDiv = window._unifiedTestResults;
      
      // Add section header
      const sectionHeader = document.createElement('div');
      sectionHeader.style.fontWeight = 'bold';
      sectionHeader.style.fontSize = '16px';
      sectionHeader.style.marginTop = '15px';
      sectionHeader.style.marginBottom = '10px';
      sectionHeader.style.borderBottom = '1px solid white';
      sectionHeader.textContent = 'TREE COLLISION TESTS';
      resultsDiv.appendChild(sectionHeader);
    } else {
      resultsDiv = document.createElement('div');
      resultsDiv.id = 'tree-test-results';
      resultsDiv.style.position = 'absolute';
      resultsDiv.style.top = '10px';
      resultsDiv.style.left = '10px';
      resultsDiv.style.backgroundColor = 'rgba(0, 0, 0, 0.7)';
      resultsDiv.style.color = 'white';
      resultsDiv.style.padding = '10px';
      resultsDiv.style.fontFamily = 'monospace';
      resultsDiv.style.fontSize = '14px';
      resultsDiv.style.zIndex = '9999';
      resultsDiv.style.maxHeight = '80%';
      resultsDiv.style.overflow = 'auto';
      document.body.appendChild(resultsDiv);
    }
    
    let testsPassed = 0;
    let testsFailed = 0;
    
    function logResult(name, passed, message) {
      const result = document.createElement('div');
      result.textContent = `${passed ? '✓' : '✗'} ${name}: ${message || ''}`;
      result.style.color = passed ? '#4CAF50' : '#FF5252';
      resultsDiv.appendChild(result);
      
      if (passed) testsPassed++;
      else testsFailed++;
      
      // Log to console as well
      console.log(`${passed ? 'PASS' : 'FAIL'}: ${name} - ${message || ''}`);
    }
    
    function assert(condition, name, message) {
      if (condition) {
        logResult(name, true, message || 'Test passed');
      } else {
        logResult(name, false, message || 'Test failed');
      }
    }
    
    // Test 1: Tree Position Array Verification
    // The forest is now rendered with InstancedMesh (one draw per geometry/material)
    // instead of a Group-of-Meshes per tree, so there is no per-tree scene object to
    // count. Each tree contributes EXACTLY one trunk instance, so the trunk
    // chunks' summed `.count` must equal the collision array length — a stronger,
    // exact check than the old ±10% Group tally.
    function testTreePositionArray() {
      // Find the instanced forest meshes; identify the trunk mesh by its userData tag.
      let forestMeshCount = 0;
      let trunkInstances = 0;
      for (let i = 0; i < scene.children.length; i++) {
        const object = scene.children[i];
        if (object.name === 'forestInstanced' && object.isInstancedMesh) {
          forestMeshCount++;
          if (object.userData && ['trunk', 'ezBranches'].includes(object.userData.forestPart)) trunkInstances += object.count;
        }
      }

      const collisionTrees = treePositions.length;

      console.log(`Instanced forest meshes in scene: ${forestMeshCount}`);
      console.log(`Trunk instances: ${trunkInstances}`);
      console.log(`Trees in collision array: ${collisionTrees}`);

      assert(forestMeshCount >= 1, 'Instanced Forest Present',
        forestMeshCount >= 1 ?
        `Forest rendered as ${forestMeshCount} InstancedMesh(es)` :
        'No forestInstanced meshes found in the scene');

      // One trunk instance per placed tree → exact match with the collision array.
      assert(trunkInstances === collisionTrees, 'Tree Count Consistency',
        trunkInstances === collisionTrees ?
        `Trunk instances exactly match collision trees: ${trunkInstances}` :
        `Trunk instances (${trunkInstances}) differ from collision trees (${collisionTrees})`);
    }
    
    // Use the same lower-course tree for the hit and the two jump controls.
    // A disconnected collision callback would otherwise make every jump pass.
    function testExtendedTerrainTreeCollision() {
      const ground = stepAtTree(window, { extended: true });
      assert(ground.hit, 'Extended Terrain Tree Collision', ground.detail);
      const low = stepAtTree(window, { extended: true, height: 4 });
      assert(low.hit, 'Low jump hits trunk', low.detail);
      const high = stepAtTree(window, { extended: true, height: 7 });
      assert(high.cleared, 'Tree Jumping', high.detail);
    }

    // Test 3: Tree Positioning with Snow Splash Effects
    // This test verifies that the snow splash effects don't affect tree collision detection
    function testTreeCollisionWithSnowSplash() {
      // Save original state
      const originalPos = {x: pos.x, y: pos.y, z: pos.z};
      const originalVelocity = {x: velocity.x, z: velocity.z};
      const originalIsInAir = isInAir;
      const originalJumpCooldown = jumpCooldown;
      const originalGameActive = gameActive;
      const originalShowGameOver = window.showGameOver;
      
      resetSnowman();
      gameActive = true;
      isInAir = false;
      
      // Find a tree to collide with
      let testTree = null;
      for (let i = 0; i < treePositions.length; i++) {
        if (Math.abs(treePositions[i].x) >= 20) { // Away from the center
          testTree = treePositions[i];
          break;
        }
      }
      
      if (!testTree) {
        assert(false, 'Snow Splash Tree Collision', 'No suitable tree found for testing');
      } else {
        // Position snowman near the tree
        pos.x = testTree.x;
        pos.z = testTree.z;
        pos.y = Utils.getTerrainHeight(pos.x, pos.z);
        
        // The reset sampled the spawn height. Teleporting straight to a trunk
        // at speed would turn the entire elevation change into a takeoff.
        // Keep this splash probe grounded for its five 0.1 s steps.
        jumpCooldown = 1;
        // Set high velocity to generate lots of snow particles
        velocity.x = 5;
        velocity.z = -15;
        
        // Track if collision is detected
        let collisionDetected = false;
        window.showGameOver = function(reason) {
          console.log(`SNOW TEST: showGameOver called with reason: ${reason}`);
          if (reason.includes('tree')) {
            collisionDetected = true;
          }
        };
        
        // Run animation cycle with snow particles active
        for (let i = 0; i < 5; i++) {
          // Create substantial snow splash effect
          Utils.updateSnowSplash(snowSplash, 0.1, snowman, velocity, isInAir, scene);
          
          // Ensure snowman position is properly restored in animation loop
          snowman.position.set(pos.x, pos.y, pos.z);
          
          // Run update cycle
          updateSnowman(0.1);
          
          if (collisionDetected) break;
        }
        
        assert(collisionDetected && !isInAir, 'Snow Splash Tree Collision',
          collisionDetected && !isInAir ?
          'Detected a grounded tree impact with snow splash effects active' :
          'Expected a grounded tree impact with snow splash effects active');
      }
      
      // Restore original state
      window.showGameOver = originalShowGameOver;
      pos.x = originalPos.x;
      pos.y = originalPos.y;
      pos.z = originalPos.z;
      velocity.x = originalVelocity.x;
      velocity.z = originalVelocity.z;
      isInAir = originalIsInAir;
      jumpCooldown = originalJumpCooldown;
      gameActive = originalGameActive;
    }
    
    // Run all tests
    try {
      testTreePositionArray();
      testExtendedTerrainTreeCollision();
      testTreeCollisionWithSnowSplash();
      
      // Show test summary
      const summary = document.createElement('div');
      summary.style.fontWeight = 'bold';
      summary.style.borderTop = '1px solid white';
      summary.style.marginTop = '10px';
      summary.style.paddingTop = '10px';
      
      // Only update the global test counts if we're in the unified test runner
      if (window._unifiedTestCounts) {
        console.log(`Tree tests reporting ${testsPassed} passed, ${testsFailed} failed to unified test runner`);
        window._unifiedTestCounts.passed += testsPassed;
        window._unifiedTestCounts.failed += testsFailed;
      }
      
      summary.textContent = `Tree tests completed: ${testsPassed} passed, ${testsFailed} failed`;
      resultsDiv.appendChild(summary);
      
      console.log(`=== TREE TESTING COMPLETE: ${testsPassed} passed, ${testsFailed} failed ===`);
      
      // Signal completion to unified runner if applicable
      if (window._testCompleteCallback) {
        window._testCompleteCallback('tree');
      }
    } catch (e) {
      console.error('Test error:', e);
      const errorDiv = document.createElement('div');
      errorDiv.textContent = `ERROR: ${e.message}`;
      errorDiv.style.color = 'red';
      resultsDiv.appendChild(errorDiv);
      
      if (window._testCompleteCallback) {
        window._testCompleteCallback('tree', e);
      }
    }
  }
})();
